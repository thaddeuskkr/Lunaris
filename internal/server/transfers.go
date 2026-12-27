package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type manifest struct {
	Review                  string `json:"review,omitempty"`
	Volume, Path, Policy    string
	Size, Mtime, Chunk, TTL int64
	Hashes                  []string
}

var lowerHex = [256]bool{
	'0': true, '1': true, '2': true, '3': true, '4': true,
	'5': true, '6': true, '7': true, '8': true, '9': true,
	'a': true, 'b': true, 'c': true, 'd': true, 'e': true, 'f': true,
}

// Signed-in and guest uploads accept only lowercase SHA-256 hex. Check
// the wire representation directly without decoding each digest to bytes.
func (in manifest) validateHashes(message string) {
	for _, value := range in.Hashes {
		require(len(value) == sha256.Size*2, 400, message)
		for i := range len(value) {
			require(lowerHex[value[i]], 400, message)
		}
	}
}

// Keep the historical key format without formatting the full manifest
// into a second, potentially multi-megabyte string.
func hashManifest(prefix, hashes string) string {
	h := sha256.New()
	h.Write([]byte(prefix))
	buf := make([]byte, min(len(hashes), 32<<10))
	for len(hashes) > 0 {
		n := copy(buf, hashes)
		h.Write(buf[:n])
		hashes = hashes[n:]
	}
	return hex.EncodeToString(h.Sum(nil))
}

func manifestKey(size, chunk int64, hashes string) string {
	return hashManifest(fmt.Sprintf("%d:%d:", size, chunk), hashes)
}

type job struct {
	edit                                                             bool
	ID, UID, Volume, Path, Policy, State, Target, Stamp, Destination string
	Size, Mtime, Chunk, TTL, Finished                                int64
}

func (j job) part() string       { return stage + "-part-" + j.ID }
func (j job) count() int         { return int((j.Size + j.Chunk - 1) / j.Chunk) }
func (j job) length(i int) int64 { return min(j.Chunk, j.Size-int64(i)*j.Chunk) }
func stamp(st fs.FileInfo) string {
	return fmt.Sprintf("%d:%d:%d", st.Sys().(*syscall.Stat_t).Ino, st.Size(), st.ModTime().UnixNano())
}
func (s *Server) load(id string) job {
	var j job
	check(s.db.QueryRow("SELECT id,uid,vid,path,policy,state,target,stamp,size,mtime,chunk,ttl,finished,coalesce((SELECT destination FROM upload_routes WHERE id=uploads.id),path) FROM uploads WHERE id=?", id).Scan(&j.ID, &j.UID, &j.Volume, &j.Path, &j.Policy, &j.State, &j.Target, &j.Stamp, &j.Size, &j.Mtime, &j.Chunk, &j.TTL, &j.Finished, &j.Destination))
	return j
}
func (s *Server) owned(u user, id string, rights int) (job, volume) {
	j := s.load(id)
	require(j.UID == u.ID && j.Policy != "guest" && j.Policy != "extract", 404, "Not found")
	v := s.access(u, j.Volume, rights)
	require(v.permits(j.Path, rights) && v.permits(j.Destination, rights) && (j.Target == "" || v.permits(j.Target, rights)), 403, "Folder permission denied")
	return j, v
}

// Striped job locks let unrelated writes proceed during network reads and integrity scans.
func (s *Server) lockFor(id string) *sync.RWMutex {
	b := sha256.Sum256([]byte(id))
	return &s.jobs[b[0]]
}
func (s *Server) transferRoutes() {
	s.route("GET /api/v1/transfers/stats", s.transferStats)
	s.storageRoute("POST /api/v1/uploads/plan", s.planUploads)
	s.storageRoute("POST /api/v1/uploads", s.start)
	s.storageRoute("GET /api/v1/uploads", func(w http.ResponseWriter, r *http.Request, u user) {
		out := []object{}
		for _, v := range s.volumes(u) {
			if v.Rights&Write == 0 {
				continue
			}
			for _, row := range s.rows(`SELECT id,vid,path,target,size,chunk,mtime,state,finished,ttl,coalesce((SELECT destination FROM upload_routes WHERE id=uploads.id),path) destination,
    coalesce((SELECT sum(min(chunk,size-n*chunk)) FROM parts p WHERE p.id=uploads.id),0) AS received,created
    FROM uploads WHERE uid=? AND vid=? AND policy<>'guest' AND state IN ('active','done','publishing') ORDER BY state,created DESC LIMIT 500`, u.ID, v.ID) {
				if v.permits(row["path"].(string), Write) && v.permits(row["target"].(string), Write) && v.permits(row["destination"].(string), Write) {
					out = append(out, row)
				}
			}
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
			require(v.permits(j.Target, Delete), 403, "Delete access required")
			require(now()-j.Finished <= 86400, 409, "Undo period ended")
			s.erase(v, j, false)
		default:
			fail(409, "Upload unavailable")
		}
		respond(w, true)
	})
}
func removePart(v volume, j job) {
	if j.Policy == "extract" {
		check(v.Root.RemoveAll(j.part()))
		return
	}
	if e := v.Root.Remove(j.part()); !errors.Is(e, fs.ErrNotExist) {
		check(e)
	}
}

// The (id,n) primary key lets us walk gaps in order. A partial download
// needs only the first gap, even when the manifest has 262144 chunks.
func (s *Server) missingChunks(j job, limit int) []int {
	missing := []int{}
	if limit == 0 {
		return missing
	}
	count := j.count()
	rows, err := s.db.Query("SELECT n FROM parts WHERE id=? ORDER BY n", j.ID)
	check(err)
	defer rows.Close()
	var next, n int
	for rows.Next() {
		check(rows.Scan(&n))
		require(n >= next && n < count, 409, "Invalid upload progress")
		for ; next < n; next++ {
			missing = append(missing, next)
			if len(missing) == limit {
				return missing
			}
		}
		next = n + 1
	}
	check(rows.Err())
	// Usually all remaining chunks are missing on a fresh upload.
	tail := min(count-next, limit-len(missing))
	missing = slices.Grow(missing, tail)
	for i := range tail {
		missing = append(missing, next+i)
	}
	return missing
}
func (s *Server) status(j job) object {
	missing := []int{}
	if j.State == "active" {
		missing = s.missingChunks(j, j.count())
	}
	return object{"id": j.ID, "missing": missing, "state": j.State, "target": j.Target}
}
func (s *Server) start(w http.ResponseWriter, r *http.Request, u user) {
	var in manifest
	decodeJSON(r, &in, 18<<20, "Invalid manifest")
	valid(in.Path)
	require(in.Path != "" && in.Size >= 0 && in.Size <= 8<<40 && in.Chunk >= 1<<20 && in.Chunk <= 32<<20 && len(in.Hashes) <= 262144 && int64(len(in.Hashes)) == (in.Size+in.Chunk-1)/in.Chunk, 400, "Invalid chunk layout")
	require(in.TTL >= 0 && in.TTL <= 315360000 && in.Mtime >= 0 && in.Mtime < 253402300800000, 400, "Invalid timestamps")
	require(in.Policy == "rename" || in.Policy == "skip" || replaces(in.Policy) || in.Policy == "fail", 400, "Unknown collision policy")
	in.validateHashes("Invalid SHA-256 digest")
	hashes := strings.Join(in.Hashes, "")
	key := manifestKey(in.Size, in.Chunk, hashes)
	initial := s.access(u, in.Volume, Write)
	candidate := in
	if u.device == nil {
		candidate.Path = initial.organized(in.Path, now())
	}
	same := identical(r.Context(), initial, candidate, hashes)
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.current(r)
	require(current.ID == u.ID, 401, "Session expired")
	current.home = u.home
	v := s.access(current, in.Volume, Write)
	require(v.rules.Revision == initial.rules.Revision && v.permits(in.Path, Write), 403, "Drive access changed")
	s.checkReview(v, candidate.Path, in.Policy, in.Review)
	existing := v.inspect(candidate.Path, true)
	var id string
	err := s.db.QueryRow("SELECT id FROM uploads WHERE uid=? AND vid=? AND path=? AND key=? AND policy<>'guest' AND state IN ('active','publishing')", u.ID, v.ID, in.Path, key).Scan(&id)
	if expected := r.URL.Query().Get("resume"); expected != "" {
		require(id == expected, 409, "Choose the same file to resume this upload")
	}
	if err == nil {
		j := s.load(id)
		if r.URL.Query().Get("strict") == "1" || in.Review != "" {
			require(j.Policy == in.Policy && j.TTL == in.TTL && j.Destination == candidate.Path, 409, "Existing upload has different conflict or expiry settings")
		}
		if j.State == "publishing" {
			s.recoverOne(v, j)
			j = s.load(id)
		}
		if j.State == "active" {
			require(v.permits(j.Destination, Write), 403, "Folder permission denied")
			s.admitUpload(r.Context(), current, v, j.Size, j.ID)
			s.ensurePart(v, j)
		}
		respond(w, s.status(j))
		return
	}
	if err != sql.ErrNoRows {
		check(err)
	}
	require(!replaces(in.Policy) && in.TTL == 0 || v.permits(candidate.Path, Delete), 403, "Delete access required for replace or expiration")
	if in.Policy == "newer" || in.Policy == "different" {
		require(v.permits(candidate.Path, List|Read), 403, "List and Read access required to compare files")
	}
	if existing != nil {
		require(in.Policy != "fail" && (!replaces(in.Policy) || !existing.IsDir()), 409, "Destination exists")
		if !existing.IsDir() && v.permits(candidate.Path, List|Read) && (same == stamp(existing) || (in.Policy == "newer" && existing.ModTime().UnixMilli() >= in.Mtime)) {
			respond(w, object{"id": "", "missing": []int{}, "state": "done", "target": candidate.Path, "skipped": true, "identical": same == stamp(existing)})
			return
		}
	}
	s.admitUpload(r.Context(), current, v, in.Size, "")
	id = token()
	// Cap random verification lookups at 16 KiB per request even for multi-TiB files.
	s.tx(func(t *sql.Tx) {
		insertManifest(t, id, u.ID, v.ID, in, hashes, key)
		run(t, "INSERT INTO transfer_jobs(id) VALUES(?)", id)
		if in.Review != "" {
			run(t, "INSERT INTO upload_reviews VALUES(?,?)", id, in.Review)
		}
		if v.Live && in.Size > 0 {
			run(t, "INSERT INTO live_jobs VALUES(?,?)", id, now())
		}
		if candidate.Path != in.Path {
			run(t, "INSERT INTO upload_routes VALUES(?,?)", id, candidate.Path)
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

// Reuse this principal's own uploads and unowned, indexed regular files in
// the same readable volume. Never reuse an upload attributed to another user.
// A linked part is never opened for writing. Replacement always swaps in a new inode.
func (s *Server) reuse(ctx context.Context, v volume, j job, key, hashes string) {
	var src, want string
	err := s.db.QueryRow("SELECT target,stamp FROM uploads WHERE uid=? AND vid=? AND key=? AND state='done' ORDER BY finished DESC LIMIT 1", j.UID, j.Volume, key).Scan(&src, &want)
	if err == sql.ErrNoRows && v.Rights&List != 0 && j.Chunk == indexChunk(j.Size) {
		err = s.db.QueryRow(`SELECT i.path,i.stamp FROM file_index i WHERE i.vid=? AND i.content=? AND i.suspect=0
		    AND NOT EXISTS(SELECT 1 FROM files f JOIN ownership o ON f.id=o.fid WHERE f.vid=i.vid AND f.path=i.path AND o.uid<>?)
		    ORDER BY i.path LIMIT 1`, j.Volume, key, j.UID).Scan(&src, &want)
	}
	if err == sql.ErrNoRows {
		return
	}
	check(err)
	if !v.permits(src, Read) || len(v.restricted) > 0 && !v.permits(src, List) {
		return
	}
	st, err := sharedFile(v.Root, src)
	if err != nil || st == nil || stamp(st) != want {
		return
	}
	f, e := v.Root.Open(src)
	check(e)
	defer f.Close()
	if len(j.verify(ctx, f, hashes)) != 0 {
		return
	}
	linked := s.settings.Load().Deduplicate && st.ModTime().Equal(time.UnixMilli(j.Mtime)) && v.Root.Link(src, j.part()) == nil
	if !linked && !clonePart(v, f, j.part()) {
		out, e := v.Root.OpenFile(j.part(), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		check(e)
		defer out.Close()
		n, e := io.Copy(out, io.NewSectionReader(f, 0, j.Size))
		check(e)
		if n != j.Size {
			return // The source shrank. No chunks can be acknowledged.
		}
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
	s.writeChunk(w, r, v, j, n, func() {
		current := s.current(r)
		require(current.ID == u.ID, 401, "Session expired")
		current.home = u.home
		v = s.access(current, j.Volume, Write)
		require(v.permits(j.Destination, Write) && v.permits(j.Path, Write), 403, "Folder permission denied")
		s.checkReservation(r.Context(), current, v, j)
	})
}
func (s *Server) writeChunk(w http.ResponseWriter, r *http.Request, v volume, j job, n int, reauthorize func()) {
	id := j.ID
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
	reauthorize()
	s.tx(func(t *sql.Tx) {
		run(t, "INSERT INTO parts VALUES(?,?)", id, n)
		run(t, "UPDATE transfer_jobs SET sent=sent+? WHERE id=?", size, id)
	})
	respond(w, true)
}
func (j job) verify(ctx context.Context, f *os.File, hashes string) []int {
	bad := []int{}
	buf := make([]byte, min(j.Size, 256<<10))
	h := sha256.New()
	for n := range j.count() {
		check(ctx.Err())
		h.Reset()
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
	require(!replaces(j.Policy) && j.TTL == 0 || v.permits(j.Destination, Delete), 403, "Delete permission required")
	st := s.status(j)
	missing := st["missing"].([]int)
	if len(missing) > 0 && len(missing) == j.count() {
		respond(w, st)
		return
	}
	var hashes string
	check(s.db.QueryRow("SELECT hashes FROM uploads WHERE id=?", j.ID).Scan(&hashes))
	if len(missing) > 0 && !s.repeatParts(r.Context(), v, j, hashes, missing) {
		respond(w, st)
		return
	}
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
	require(!replaces(j.Policy) && j.TTL == 0 || v.permits(j.Destination, Delete), 403, "Delete permission required")
	if j.Policy == "different" || j.Policy == "newer" {
		require(v.permits(j.Destination, List|Read), 403, "List and Read access required to compare files")
	}
	if s.repairParts(v, j, info, bad) {
		respond(w, s.status(j))
		return
	}
	s.publishVerified(r.Context(), current, v, j, f, info)
	respond(w, s.status(s.load(j.ID)))
}

// A truncated part can keep its verified chunks. An oversized part cannot
// shrink on retry, and a linked part must never be written through.
func (s *Server) repairParts(v volume, j job, info fs.FileInfo, bad []int) bool {
	if len(bad) == 0 && info.Size() == j.Size {
		return false
	}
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
	return true
}

// The name being published must still refer to the verified file.
func (j job) checkStage(v volume, info fs.FileInfo) {
	live, err := v.Root.Lstat(j.part())
	check(err)
	require(os.SameFile(info, live) && stamp(info) == stamp(live) && live.Size() == j.Size, 409, "Staging file changed")
}

// Publish only after verifying the staged bytes and rechecking access.
// Caller holds rootsMu and mu. Keep the journal in sync with publication.
func (s *Server) publishVerified(ctx context.Context, u user, v volume, j job, f *os.File, info fs.FileInfo) {
	s.admitUpload(ctx, u, v, j.Size, j.ID)
	if j.Destination != "" {
		j.Path = j.Destination
	}
	target := j.Path
	s.checkUploadReview(v, target, j)
	require(v.permits(target, Write), 403, "Folder permission denied")
	overwriting := false
	if existing := v.inspect(target, true); existing != nil {
		switch j.Policy {
		case "rename", "skip":
			ext := path.Ext(target)
			for i := 1; ; i++ {
				target = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(j.Path, ext), i, ext)
				if v.inspect(target, true) == nil {
					break
				}
			}
		case "replace", "newer", "different":
			overwriting = true
			require(!existing.IsDir(), 409, "Cannot replace a folder")
			require(j.Policy != "newer" || existing.ModTime().UnixMilli() < j.Mtime, 409, "The destination has been updated since the upload started")
		default:
			fail(409, "Destination exists")
		}
	}
	j.checkStage(v, info)
	check(v.Root.MkdirAll(path.Dir(target), 0750))
	if info.Sys().(*syscall.Stat_t).Nlink == 1 {
		mt := time.UnixMilli(j.Mtime)
		check(v.Root.Chtimes(j.part(), mt, mt))
	}
	check(f.Sync())
	info, e := f.Stat()
	check(e)
	if replaces(j.Policy) && v.Retention > 0 {
		if st := v.inspect(target, true); st != nil {
			s.retainVersion(ctx, v, target, st, u.ID, j.ID)
		}
	}
	run(s.db, "UPDATE uploads SET state='publishing',target=?,stamp=? WHERE id=?", target, stamp(info), j.ID)
	if replaces(j.Policy) {
		e = v.Root.Rename(j.part(), target)
	} else {
		e = v.Root.Link(j.part(), target)
		if e == nil {
			removePart(v, j)
		}
	}
	if e != nil {
		s.abortVersion(v, j.ID)
		run(s.db, "UPDATE uploads SET state='active' WHERE id=?", j.ID)
		check(e)
	}
	if overwriting {
		s.invalidateUsage(v.ID)
	} else {
		s.addedFile(v.ID, j.UID, j.Size)
	}
	if dir, err := v.Root.Open(path.Dir(target)); err == nil {
		_ = dir.Sync()
		dir.Close()
	}
	s.complete(v, j)
}
func (s *Server) complete(v volume, j job) {
	defer s.refreshIndex(v.ID)
	id := j.ID
	var target, uid string
	s.tx(func(t *sql.Tx) {
		run(t, "UPDATE retained SET state='stored',job='' WHERE job=? AND state='copying'", id)
		var size int64
		check(t.QueryRow("SELECT target,uid,size FROM uploads WHERE id=?", id).Scan(&target, &uid, &size))
		if !v.Personal {
			attribute(t, v.ID, target, uid, size)
			if j.Policy == "guest" {
				uid = ""
			}
			run(t, "INSERT OR IGNORE INTO recent_uploads VALUES(?,?,?,?,?,?)", id, v.ID, uid, target, size, now())
		}
		// Guest uploads use the publication journal but have no resumable
		// transfer or undo action in the link owner's queue.
		if j.Policy == "guest" {
			run(t, "UPDATE guest_jobs SET done=1,touched=? WHERE id=?", now(), id)
			run(t, "DELETE FROM uploads WHERE id=?", id)
			return
		}
		var sent int64
		err := t.QueryRow("SELECT sent FROM transfer_jobs WHERE id=?", id).Scan(&sent)
		if err != sql.ErrNoRows {
			check(err)
			transferUsage(t, uid, 0, 0, 0, 0, size, max(0, size-sent))
			run(t, "DELETE FROM transfer_jobs WHERE id=?", id)
			run(t, "DELETE FROM upload_reviews WHERE id=?", id)
		}
		rememberItems(t, uid, fileID(t, v.ID, target))
		run(t, "UPDATE uploads SET state='done',finished=?,hashes='' WHERE id=?", now(), id)
		run(t, "DELETE FROM hashpages WHERE id=?", id)
		run(t, "DELETE FROM parts WHERE id=?", id)
	})
	if j.Policy == "guest" {
		uid = ""
	}
	op := "upload"
	if j.edit {
		op = "Edit text"
	}
	s.emitEvent(v, uid, op, target, "")
}
func (s *Server) recoverOne(v volume, j job) {
	s.invalidateUsage(v.ID)
	st := v.inspect(j.Target, true)
	if st != nil && stamp(st) == j.Stamp {
		removePart(v, j)
		s.complete(v, j)
		return
	}
	s.abortVersion(v, j.ID)
	if j.Policy == "guest" && !s.exists("SELECT 1 FROM guest_jobs WHERE id=?", j.ID) {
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
	end := j.Size
	if m := s.missingChunks(j, 1); len(m) > 0 {
		end = int64(m[0]) * j.Chunk
	}
	require(end > 0, 409, "No verified prefix yet")
	f, e := v.Root.Open(j.part())
	check(e)
	defer f.Close()
	st, e := f.Stat()
	check(e)
	require(st.Mode().IsRegular() && st.Size() >= end, 409, "Staged file changed. Resume the upload.")
	serve(w, r, j.Path+".partial", st, io.NewSectionReader(f, 0, end), false)
}
func (s *Server) erase(v volume, j job, expired bool) {
	st := v.inspect(j.Target, true)
	if st != nil && stamp(st) == j.Stamp && !st.IsDir() {
		if expired {
			v.Retention = 0
		}
		s.deleteItem(context.Background(), v, j.Target, j.UID, st, true)
		s.refreshIndex(v.ID)
	} else {
		run(s.db, "UPDATE uploads SET state='stale' WHERE id=?", j.ID)
		fail(409, "File missing or changed")
	}
	run(s.db, "UPDATE uploads SET state='removed' WHERE id=?", j.ID)
	if !expired {
		s.auditFile(v, j.UID, "undo upload", j.Target, "")
	}
}

// Isolate each maintenance item so a failed recovery does not skip later
// entries. Release the locks between items to let foreground work proceed.
func (s *Server) maintain(kind string, work func()) {
	defer func() {
		if e := recover(); e != nil {
			log.Println(kind+" maintenance:", e)
		}
	}()
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	work()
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
	run(s.db, "DELETE FROM audit_log WHERE at<? OR id<=(SELECT max(id)-100000 FROM audit_log)", now()-90*86400)
	run(s.db, "DELETE FROM transfer_usage WHERE day<?", transferDay()-29)
	s.expireGuestJobs()
	run(s.db, "DELETE FROM recent_uploads WHERE finished<?", now()-30*86400)
	run(s.db, "DELETE FROM live_jobs WHERE touched<? AND id IN (SELECT id FROM uploads WHERE state<>'active')", now()-86400)
	s.recoverFileChanges()
	s.sweepHistory()
	run(s.db, "DELETE FROM undo_steps WHERE expires<=?", now())
	run(s.db, "DELETE FROM admissions WHERE created<=?", now()-3600)
	run(s.db, "DELETE FROM app_passwords WHERE expires>0 AND expires<=?", now())
	run(s.db, "DELETE FROM shares WHERE expires>0 AND expires<=?", now())
	run(s.db, "DELETE FROM share_sessions WHERE expires<=?", now())
	run(s.db, "DELETE FROM archives WHERE expires<=?", now())
	run(s.db, "DELETE FROM sessions WHERE expires<=?", now())
	run(s.db, "DELETE FROM flows WHERE expires<=?", now())
	for _, id := range s.textColumn(`SELECT id FROM uploads WHERE state IN ('publishing','abandoned') OR (state='done' AND ttl>0 AND finished+ttl<=?)`, now()) {
		s.maintain("upload", func() {
			j := s.load(id)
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
				s.erase(v, j, true)
			}
		})
	}
}

func insertManifest(t *sql.Tx, id, uid, vid string, in manifest, hashes, key string) {
	run(t, `INSERT INTO uploads(id,uid,vid,path,size,mtime,chunk,hashes,key,policy,ttl,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, id, uid, vid, in.Path, in.Size, in.Mtime, in.Chunk, hashes, key, in.Policy, in.TTL, now())

	for index := 0; index < len(hashes)/64; index += 256 {
		run(t, "INSERT INTO hashpages VALUES(?,?,?)", id, index/256, hashes[64*index:64*min(index+256, len(hashes)/64)])
	}
}
