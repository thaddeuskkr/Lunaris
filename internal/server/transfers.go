package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type manifest struct {
	Volume, Path, Policy    string
	Size, Mtime, Chunk, TTL int64
	Hashes                  []string
}
type job struct {
	ID, UID, Volume, Path, Policy, State, Target, Stamp string
	Size, Mtime, Chunk, TTL, Finished                   int64
}

func (j job) part() string       { return stage + "-part-" + j.ID }
func (j job) count() int         { return int((j.Size + j.Chunk - 1) / j.Chunk) }
func (j job) length(i int) int64 { return min(j.Chunk, j.Size-int64(i)*j.Chunk) }
func stamp(st fs.FileInfo) string {
	return fmt.Sprintf("%d:%d:%d", st.Sys().(*syscall.Stat_t).Ino, st.Size(), st.ModTime().UnixNano())
}
func (s *Server) load(id string) job {
	var j job
	check(s.db.QueryRow("SELECT id,uid,vid,path,policy,state,target,stamp,size,mtime,chunk,ttl,finished FROM uploads WHERE id=?", id).Scan(&j.ID, &j.UID, &j.Volume, &j.Path, &j.Policy, &j.State, &j.Target, &j.Stamp, &j.Size, &j.Mtime, &j.Chunk, &j.TTL, &j.Finished))
	return j
}
func (s *Server) owned(u user, id string, rights int) (job, volume) {
	j := s.load(id)
	require(j.UID == u.ID && j.Policy != "guest", 404, "Not found")
	return j, s.access(u, j.Volume, rights)
}

// Striped job locks let unrelated writes proceed during network reads and integrity scans.
func (s *Server) lockFor(id string) *sync.RWMutex {
	b := sha256.Sum256([]byte(id))
	return &s.jobs[b[0]]
}
func (s *Server) transferRoutes() {
	s.storageRoute("POST /api/v1/uploads", s.start)
	s.storageRoute("GET /api/v1/uploads", func(w http.ResponseWriter, r *http.Request, u user) {
		out := []object{}
		for _, v := range s.volumes(u) {
			if v.Rights&Write == 0 {
				continue
			}
			out = append(out, s.rows(`SELECT id,vid,path,target,size,mtime,state,finished,ttl,
    coalesce((SELECT sum(min(chunk,size-n*chunk)) FROM parts p WHERE p.id=uploads.id),0) AS received,created
    FROM uploads WHERE uid=? AND vid=? AND policy<>'guest' AND state IN ('active','done','publishing') ORDER BY state,created DESC LIMIT 500`, u.ID, v.ID)...)
		}
		respond(w, out)
	})
	s.storageRoute("GET /api/v1/uploads/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		j, _ := s.owned(u, r.PathValue("id"), Write)
		respond(w, s.status(j))
	})
	s.storageRoute("PUT /api/v1/uploads/{id}/{index}", s.put)
	s.storageRoute("POST /api/v1/uploads/{id}/finish", s.finish)
	s.storageRoute("GET /api/v1/uploads/{id}/content", s.partial)
	s.storageRoute("DELETE /api/v1/uploads/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		lock := s.lockFor(r.PathValue("id"))
		lock.Lock()
		defer lock.Unlock()
		s.mu.Lock()
		defer s.mu.Unlock()
		j, v := s.owned(u, r.PathValue("id"), Write)
		switch j.State {
		case "active":
			removePart(v, j)
			run(s.db, "DELETE FROM uploads WHERE id=?", j.ID)
		case "done":
			require(!r.URL.Query().Has("cancel"), 409, "Upload already complete")
			require(v.Rights&Delete != 0, 403, "Delete access required")
			require(now()-j.Finished <= 86400, 409, "Undo period ended")
			s.erase(v, j)
		default:
			fail(409, "Upload unavailable")
		}
		respond(w, true)
	})
}
func removePart(v volume, j job) {
	if e := v.Root.Remove(j.part()); !errors.Is(e, fs.ErrNotExist) {
		check(e)
	}
}
func (s *Server) status(j job) object {
	missing := []int{}
	if j.State == "active" {
		done := make([]bool, j.count())
		rows, e := s.db.Query("SELECT n FROM parts WHERE id=?", j.ID)
		check(e)
		defer rows.Close()
		for rows.Next() {
			var n int
			check(rows.Scan(&n))
			done[n] = true
		}
		check(rows.Err())
		for i, ok := range done {
			if !ok {
				missing = append(missing, i)
			}
		}
	}
	return object{"id": j.ID, "missing": missing, "state": j.State, "target": j.Target}
}
func (s *Server) start(w http.ResponseWriter, r *http.Request, u user) {
	var in manifest
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 18<<20))
	d.DisallowUnknownFields()
	require(d.Decode(&in) == nil, 400, "Invalid manifest")
	valid(in.Path)
	require(in.Path != "" && in.Size >= 0 && in.Size <= 8<<40 && in.Chunk >= 1<<20 && in.Chunk <= 32<<20 && len(in.Hashes) <= 262144 && int64(len(in.Hashes)) == (in.Size+in.Chunk-1)/in.Chunk, 400, "Invalid chunk layout")
	require(in.TTL >= 0 && in.TTL <= 315360000 && in.Mtime >= 0 && in.Mtime < 253402300800000, 400, "Invalid timestamps")
	require(in.Policy == "rename" || in.Policy == "replace" || in.Policy == "fail", 400, "Unknown collision policy")
	for _, h := range in.Hashes {
		_, e := hex.DecodeString(h)
		require(e == nil && len(h) == 64 && strings.ToLower(h) == h, 400, "Invalid SHA-256 digest")
	}
	hashes := strings.Join(in.Hashes, "")
	key := digest(fmt.Sprintf("%d:%d:%s", in.Size, in.Chunk, hashes))
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.access(u, in.Volume, Write)
	existing := v.inspect(in.Path, true)
	var id string
	err := s.db.QueryRow("SELECT id FROM uploads WHERE uid=? AND vid=? AND path=? AND key=? AND state IN ('active','publishing')", u.ID, v.ID, in.Path, key).Scan(&id)
	if expected := r.URL.Query().Get("resume"); expected != "" {
		require(id == expected, 409, "Choose the same file to resume this upload")
	}
	if err == nil {
		j := s.load(id)
		if j.State == "publishing" {
			s.recoverOne(v, j)
			j = s.load(id)
		}
		if j.State == "active" {
			s.quota(r.Context(), u, v, j.Size, j.ID)
			s.ensurePart(v, j)
		}
		respond(w, s.status(j))
		return
	}
	if err != sql.ErrNoRows {
		check(err)
	}
	require(in.Policy != "replace" && in.TTL == 0 || v.Rights&Delete != 0, 403, "Delete access required for replace or expiration")
	if existing != nil {
		require(in.Policy != "fail" && (in.Policy != "replace" || !existing.IsDir()), 409, "Destination exists")
	}
	s.quota(r.Context(), u, v, in.Size, "")
	id = token()
	// Cap random verification lookups at 16 KiB per request even for multi-TiB files.
	s.tx(func(t *sql.Tx) {
		run(t, `INSERT INTO uploads(id,uid,vid,path,size,mtime,chunk,hashes,key,policy,ttl,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, id, u.ID, v.ID, in.Path, in.Size, in.Mtime, in.Chunk, hashes, key, in.Policy, in.TTL, now())

		for index := 0; index < len(in.Hashes); index += 256 {
			run(t, "INSERT INTO hashpages VALUES(?,?,?)", id, index/256, hashes[64*index:64*min(index+256, len(in.Hashes))])
		}
	})
	j := s.load(id)
	if v.Rights&Read != 0 {
		s.reuse(r.Context(), v, j, key, hashes)
	}
	s.ensurePart(v, j)
	respond(w, s.status(j))
}
func (s *Server) ensurePart(v volume, j job) {
	st, e := v.Root.Lstat(j.part())
	if e == nil && st.Sys().(*syscall.Stat_t).Nlink > 1 {
		var n int
		check(s.db.QueryRow("SELECT count(*) FROM parts WHERE id=?", j.ID).Scan(&n))
		if n != j.count() {
			removePart(v, j)
			e = fs.ErrNotExist
		}
	}
	if errors.Is(e, fs.ErrNotExist) {
		run(s.db, "DELETE FROM parts WHERE id=?", j.ID)
		f, e := v.Root.OpenFile(j.part(), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
		check(e)
		check(f.Close())
	} else {
		check(e)
		require(st.Mode().IsRegular(), 409, "Invalid staging file")
	}
}

// Only an upload by this principal in this same readable volume is a candidate.
// A linked part is never opened for writing. Replacement always swaps in a new inode.
func (s *Server) reuse(ctx context.Context, v volume, j job, key, hashes string) {
	var src, want string
	err := s.db.QueryRow("SELECT target,stamp FROM uploads WHERE uid=? AND vid=? AND key=? AND state='done' ORDER BY finished DESC LIMIT 1", j.UID, j.Volume, key).Scan(&src, &want)
	if err == sql.ErrNoRows {
		return
	}
	check(err)
	st := v.inspect(src, true)
	if st == nil || st.IsDir() || stamp(st) != want {
		return
	}
	f, e := v.Root.Open(src)
	check(e)
	defer f.Close()
	if len(j.verify(ctx, f, hashes)) != 0 {
		return
	}
	linked := s.settings.Load().Deduplicate && st.ModTime().Equal(time.UnixMilli(j.Mtime)) && v.Root.Link(src, j.part()) == nil
	if !linked {
		out, e := v.Root.OpenFile(j.part(), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		check(e)
		defer out.Close()
		_, e = io.Copy(out, io.NewSectionReader(f, 0, j.Size))
		check(e)
		check(out.Sync())
	}
	s.tx(func(t *sql.Tx) {
		for n := range j.count() {
			run(t, "INSERT INTO parts VALUES(?,?)", j.ID, n)
		}
	})
}

func (s *Server) put(w http.ResponseWriter, r *http.Request, u user) {
	id := r.PathValue("id")
	n, err := strconv.Atoi(r.PathValue("index"))
	require(err == nil, 400, "Invalid chunk")
	lock := s.lockFor(id)
	lock.RLock()
	defer lock.RUnlock()
	j, v := s.owned(u, id, Write)
	require(j.State == "active" && n >= 0 && n < j.count(), 409, "Unexpected chunk")
	s.checkReservation(r.Context(), u, v, j)
	l := &s.locks[(int(id[0])+n)%len(s.locks)]
	l.Lock()
	defer l.Unlock()
	var want string
	var done bool
	check(s.db.QueryRow("SELECT substr(CAST(hashes AS BLOB),?,64),EXISTS(SELECT 1 FROM parts WHERE id=? AND n=?) FROM hashpages WHERE id=? AND page=?", (n%256)*64+1, id, n, id, n/256).Scan(&want, &done))
	if done {
		respond(w, true)
		return
	}
	st, e := v.Root.Lstat(j.part())
	check(e)
	require(st.Mode().IsRegular() && st.Sys().(*syscall.Stat_t).Nlink == 1, 409, "Staging file changed")
	f, e := v.Root.OpenFile(j.part(), os.O_WRONLY, 0)
	check(e)
	defer f.Close()
	size := j.length(n)
	h := sha256.New()
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(15 * time.Minute))
	defer http.NewResponseController(w).SetReadDeadline(time.Time{})
	copied, e := io.Copy(io.MultiWriter(io.NewOffsetWriter(f, int64(n)*j.Chunk), h), io.LimitReader(r.Body, size))
	var tail [1]byte
	_, end := r.Body.Read(tail[:])
	require(e == nil && copied == size && end == io.EOF && hex.EncodeToString(h.Sum(nil)) == want, 422, "Corrupt chunk. Retry transfer.")
	check(f.Sync())
	current := s.current(r)
	require(current.ID == u.ID, 401, "Session expired")
	current.home = u.home
	v = s.access(current, j.Volume, Write)
	s.checkReservation(r.Context(), current, v, j)
	run(s.db, "INSERT INTO parts VALUES(?,?)", id, n)
	respond(w, true)
}
func (j job) verify(ctx context.Context, f *os.File, hashes string) []int {
	bad := []int{}
	buf := make([]byte, 256<<10)
	for n := range j.count() {
		check(ctx.Err())
		h := sha256.New()
		size := j.length(n)
		got, e := io.CopyBuffer(h, io.NewSectionReader(f, int64(n)*j.Chunk, size), buf)
		check(e)
		if got != size || hex.EncodeToString(h.Sum(nil)) != hashes[n*64:n*64+64] {
			bad = append(bad, n)
		}
	}
	return bad
}
func (s *Server) finish(w http.ResponseWriter, r *http.Request, u user) {
	lock := s.lockFor(r.PathValue("id"))
	lock.Lock()
	defer lock.Unlock()
	j, v := s.owned(u, r.PathValue("id"), Write)
	if j.State == "publishing" {
		func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			j = s.load(j.ID)
			if j.State == "publishing" {
				s.recoverOne(v, j)
				j = s.load(j.ID)
			}
		}()
	}
	if j.State == "done" {
		respond(w, s.status(j))
		return
	}
	require(j.State == "active", 409, "Upload unavailable")
	require(j.Policy != "replace" && j.TTL == 0 || v.Rights&Delete != 0, 403, "Delete permission required")
	st := s.status(j)
	if len(st["missing"].([]int)) > 0 {
		respond(w, st)
		return
	}
	var hashes string
	check(s.db.QueryRow("SELECT hashes FROM uploads WHERE id=?", j.ID).Scan(&hashes))
	f, e := v.Root.Open(j.part())
	check(e)
	defer f.Close()
	info, e := f.Stat()
	check(e)
	bad := j.verify(r.Context(), f, hashes)
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.current(r)
	require(current.ID == u.ID, 401, "Session expired")
	current.home = u.home
	v = s.access(current, j.Volume, Write)
	require(j.Policy != "replace" && j.TTL == 0 || v.Rights&Delete != 0, 403, "Delete permission required")
	if len(bad) > 0 || info.Size() != j.Size {
		if info.Sys().(*syscall.Stat_t).Nlink > 1 || info.Size() > j.Size {
			removePart(v, j)
			s.ensurePart(v, j)
		} else {
			s.tx(func(t *sql.Tx) {
				for _, n := range bad {
					run(t, "DELETE FROM parts WHERE id=? AND n=?", j.ID, n)
				}
			})
		}
		respond(w, s.status(j))
		return
	}
	s.quota(r.Context(), u, v, j.Size, j.ID)
	target := j.Path
	if existing := v.inspect(target, true); existing != nil {
		switch j.Policy {
		case "rename":
			ext := path.Ext(target)
			for i := 1; ; i++ {
				target = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(j.Path, ext), i, ext)
				if v.inspect(target, true) == nil {
					break
				}
			}
		case "replace":
			require(!existing.IsDir(), 409, "Cannot replace a folder")
		default:
			fail(409, "Destination exists")
		}
	}
	check(v.Root.MkdirAll(path.Dir(target), 0750))
	if info.Sys().(*syscall.Stat_t).Nlink == 1 {
		mt := time.UnixMilli(j.Mtime)
		check(v.Root.Chtimes(j.part(), mt, mt))
	}
	check(f.Sync())
	info, e = f.Stat()
	check(e)
	run(s.db, "UPDATE uploads SET state='publishing',target=?,stamp=? WHERE id=?", target, stamp(info), j.ID)
	if j.Policy == "replace" {
		e = v.Root.Rename(j.part(), target)
	} else {
		e = v.Root.Link(j.part(), target)
		if e == nil {
			removePart(v, j)
		}
	}
	if e != nil {
		run(s.db, "UPDATE uploads SET state='active' WHERE id=?", j.ID)
		check(e)
	}
	if dir, err := v.Root.Open(path.Dir(target)); err == nil {
		_ = dir.Sync()
		dir.Close()
	}
	s.complete(v, j)
	respond(w, s.status(s.load(j.ID)))
}
func (s *Server) complete(v volume, j job) {
	id := j.ID
	s.tx(func(t *sql.Tx) {
		if !v.Personal {
			var target, uid string
			var size int64
			check(t.QueryRow("SELECT target,uid,size FROM uploads WHERE id=?", id).Scan(&target, &uid, &size))
			attribute(t, v.ID, target, uid, size)
		}
		// Guest uploads use the publication journal but have no resumable
		// transfer or undo action in the link owner's queue.
		if j.Policy == "guest" {
			run(t, "DELETE FROM uploads WHERE id=?", id)
			return
		}
		run(t, "UPDATE uploads SET state='done',finished=?,hashes='' WHERE id=?", now(), id)
		run(t, "DELETE FROM hashpages WHERE id=?", id)
		run(t, "DELETE FROM parts WHERE id=?", id)
	})
}
func (s *Server) recoverOne(v volume, j job) {
	st := v.inspect(j.Target, true)
	if st != nil && stamp(st) == j.Stamp {
		removePart(v, j)
		s.complete(v, j)
		return
	}
	if j.Policy == "guest" {
		removePart(v, j)
		run(s.db, "DELETE FROM uploads WHERE id=?", j.ID)
		return
	}
	s.ensurePart(v, j)
	run(s.db, "UPDATE uploads SET state='active' WHERE id=?", j.ID)
}
func (s *Server) partial(w http.ResponseWriter, r *http.Request, u user) {
	j, v := s.owned(u, r.PathValue("id"), Read|Write)
	require(j.State == "active", 409, "No active upload")
	status := s.status(j)
	end := j.Size
	if m := status["missing"].([]int); len(m) > 0 {
		end = int64(m[0]) * j.Chunk
	}
	require(end > 0, 409, "No verified prefix yet")
	f, e := v.Root.Open(j.part())
	check(e)
	defer f.Close()
	st, e := f.Stat()
	check(e)
	serve(w, r, j.Path+".partial", st, io.NewSectionReader(f, 0, end), false)
}
func (s *Server) erase(v volume, j job) {
	st := v.inspect(j.Target, true)
	if st != nil && stamp(st) == j.Stamp && !st.IsDir() {
		check(v.Root.Remove(j.Target))
		run(s.db, "DELETE FROM files WHERE vid=? AND path=?", v.ID, j.Target)
	} else {
		run(s.db, "UPDATE uploads SET state='stale' WHERE id=?", j.ID)
		fail(409, "File missing or changed")
	}
	run(s.db, "UPDATE uploads SET state='removed' WHERE id=?", j.ID)
}
func (s *Server) sweep() {
	if s.settings.Load().Revision == 0 {
		return
	}
	defer func() {
		if e := recover(); e != nil {
			log.Println("maintenance:", e)
		}
	}()
	s.attempts.Clear()
	run(s.db, "DELETE FROM shares WHERE expires>0 AND expires<=?", now())
	run(s.db, "DELETE FROM share_sessions WHERE expires<=?", now())
	run(s.db, "DELETE FROM archives WHERE expires<=?", now())
	run(s.db, "DELETE FROM sessions WHERE expires<=?", now())
	run(s.db, "DELETE FROM flows WHERE expires<=?", now())
	for _, row := range s.rows(`SELECT id FROM uploads WHERE state IN ('publishing','abandoned') OR (state='done' AND ttl>0 AND finished+ttl<=?)`, now()) {
		func() {
			defer func() {
				if e := recover(); e != nil {
					log.Println("upload maintenance:", e)
				}
			}()
			s.rootsMu.RLock()
			defer s.rootsMu.RUnlock()
			s.mu.Lock()
			defer s.mu.Unlock()
			j := s.load(row["id"].(string))
			owner := user{ID: j.UID, Admin: true, home: s.openHome(j.UID)}
			if owner.home != nil {
				defer owner.home.Root.Close()
			}
			v := s.access(owner, j.Volume, All)
			if j.State == "abandoned" {
				removePart(v, j)
				run(s.db, "DELETE FROM uploads WHERE id=?", j.ID)
			} else if j.State == "publishing" {
				s.recoverOne(v, j)
			} else if j.State == "done" && j.TTL > 0 && j.Finished+j.TTL <= now() {
				s.erase(v, j)
			}
		}()
	}
}
