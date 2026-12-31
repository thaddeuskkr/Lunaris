package server

import (
	"crypto/sha256"
	"encoding/hex"
	"mime"
	"net/http"
	"os"
	"path"
	"strconv"
	"time"
)

// Incoming data is an opt-in property of new jobs on shared drives.
// A public drop never appears here, even to readers of its parent.
func (s *Server) incomingRoutes() {
	s.storageRoute("GET /api/v1/activity", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		v := s.access(u, r.URL.Query().Get("volume"), List|Read)
		require(!v.Personal, 403, "Choose shared storage")
		respond(w, s.rows(`SELECT a.id,a.target,a.size,a.finished,a.actor='' guest,coalesce(u.name,'') name
  FROM recent_uploads a LEFT JOIN users u ON u.id=a.actor WHERE a.vid=? AND a.finished>? ORDER BY a.finished DESC LIMIT 100`, v.ID, now()-30*86400))
	})
	s.storageRoute("GET /api/v1/incoming", func(w http.ResponseWriter, r *http.Request, u user) {
		out := []object{}
		for _, v := range s.volumes(u) {
			if !v.Live || v.Rights&(List|Read) != List|Read {
				continue
			}
			rows := s.rows(`SELECT j.id,j.uid,j.vid,coalesce(d.destination,j.path) path,j.size,j.created,l.touched,
    coalesce((SELECT sum(min(j.chunk,j.size-n*j.chunk)) FROM parts WHERE id=j.id),0) received,
    EXISTS(SELECT 1 FROM parts WHERE id=j.id AND n=0) ready
    FROM live_jobs l JOIN uploads j ON j.id=l.id LEFT JOIN upload_routes d ON d.id=j.id
    WHERE j.uid<>? AND j.state='active' AND j.vid=? AND l.touched>? ORDER BY l.touched DESC LIMIT 100`, u.ID, v.ID, now()-86400)
			for _, row := range rows {
				p := row["path"].(string)
				if !v.permits(p, List|Read) || !s.liveSource(row["uid"].(string), v.ID, p) {
					continue
				}
				delete(row, "uid")
				out = append(out, row)
			}
		}
		respond(w, out)
	})
	s.storageRoute("GET /api/v1/incoming/{id}", s.liveDownload)
}

func (s *Server) liveSource(uid, vid, p string) bool {
	var admin int64
	if !scanOptional(s.db.QueryRow("SELECT admin FROM users WHERE id=? AND disabled=0 AND (?=0 OR subject IS NOT NULL)", uid, s.settings.Load().OIDC.Only), &admin) {
		return false
	}
	for _, v := range s.volumes(user{ID: uid, Admin: admin != 0}) {
		if v.ID == vid && v.Live && v.permits(p, Write) {
			return true
		}
	}
	return false
}

// Pin the staging handle and the original hash vector. No job lock is held
// during network writes or waits. Completion may rename the file and remove
// the hash pages while this reader still consumes the same inode.
func (s *Server) beginLive(r *http.Request, u user) (job, *os.File, string) {
	id := r.PathValue("id")
	lock := s.lockFor(id)
	lock.RLock()
	defer lock.RUnlock()
	j := s.load(id)
	require(j.UID != u.ID && j.Policy != "guest" && j.State == "active" && j.Size > 0, 404, "Transfer unavailable")
	v := s.access(u, j.Volume, List|Read)
	require(v.Live && v.permits(j.Destination, List|Read) && s.liveSource(j.UID, v.ID, j.Destination), 403, "Transfer unavailable")
	var hashes string
	check(s.db.QueryRow(`SELECT hashes FROM uploads j JOIN live_jobs l ON j.id=l.id WHERE j.id=? AND l.touched>? AND EXISTS(SELECT 1 FROM parts WHERE id=j.id AND n=0)`, id, now()-86400).Scan(&hashes))
	require(len(hashes) == j.count()*64, 409, "Transfer unavailable")
	st, e := v.Root.Lstat(j.part())
	check(e)
	require(st.Mode().IsRegular(), 409, "Transfer unavailable")
	file, e := v.Root.Open(j.part())
	check(e)
	opened, e := file.Stat()
	if e != nil || !os.SameFile(st, opened) {
		file.Close()
		fail(409, "Transfer changed")
	}
	return j, file, hashes
}

func (s *Server) liveReady(r *http.Request, reader string, j job, n int) bool {
	check(r.Context().Err())
	current := s.current(r)
	require(current.ID == reader, 401, "Session expired")
	v := s.access(current, j.Volume, List|Read)
	require(v.Live && v.permits(j.Destination, List|Read) && s.liveSource(j.UID, v.ID, j.Destination), 403, "Transfer unavailable")
	var state, target string
	var ready bool
	check(s.db.QueryRow(`SELECT state,target,EXISTS(SELECT 1 FROM parts WHERE id=j.id AND n=?)
  FROM uploads j JOIN live_jobs l ON l.id=j.id WHERE j.id=?`, n, j.ID).Scan(&state, &target, &ready))
	require(state == "active" || state == "publishing" || state == "done", 409, "Transfer ended")
	require(target == "" || v.permits(target, List|Read), 403, "Transfer unavailable")
	return state == "done" || ready
}

func (s *Server) liveDownload(w http.ResponseWriter, r *http.Request, u user) {
	select {
	case s.liveSlots <- struct{}{}:
		defer func() { <-s.liveSlots }()
	default:
		fail(429, "Too many live downloads")
	}
	j, file, hashes := s.beginLive(r, u)
	defer file.Close()
	sent := false
	// An incomplete binary response must end with a transport error, never
	// with an appended JSON error document mistaken for uploaded bytes.
	defer func() {
		if x := recover(); x != nil {
			if sent {
				panic(http.ErrAbortHandler)
			}
			w.Header().Del("Content-Disposition")
			w.Header().Del("Content-Length")
			panic(x)
		}
	}()
	w.Header().Set("Content-Length", strconv.FormatInt(j.Size, 10))
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": path.Base(j.Destination)}))
	w.Header().Set("X-Accel-Buffering", "no")
	if r.Method == "HEAD" {
		return
	}
	buf := make([]byte, min(j.Chunk, j.Size))
	controller := http.NewResponseController(w)
	defer controller.SetWriteDeadline(time.Time{})
	for n := range j.count() {
		until := time.Now().Add(2 * time.Minute)
		for !s.liveReady(r, u.ID, j, n) {
			require(time.Now().Before(until), 408, "Upload stalled")
			select {
			case <-s.stop:
				fail(503, "Server stopping")
			case <-r.Context().Done():
				check(r.Context().Err())
			case <-time.After(500 * time.Millisecond):
			}
		}
		b := buf[:j.length(n)]
		_, e := file.ReadAt(b, int64(n)*j.Chunk)
		check(e)
		sum := sha256.Sum256(b)
		var encoded [2 * sha256.Size]byte
		hex.Encode(encoded[:], sum[:])
		require(string(encoded[:]) == hashes[n*64:n*64+64], 409, "Transfer changed")
		_ = controller.SetWriteDeadline(time.Now().Add(2 * time.Minute))
		sent = true
		_, e = w.Write(b)
		check(e)
		_ = controller.Flush()
	}
}
