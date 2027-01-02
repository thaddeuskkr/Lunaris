package server

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"runtime"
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

// Keep one encoder per stream. The returned bytes are consumed before
// the next digest, without allocating two new slices and a string per chunk.
type chunkDigest struct {
	sum     [sha256.Size]byte
	encoded [2 * sha256.Size]byte
}

func (d *chunkDigest) encode(h hash.Hash) []byte {
	hex.Encode(d.encoded[:], h.Sum(d.sum[:0]))
	return d.encoded[:]
}

type transferBuffer [256 << 10]byte

var transferBuffers = sync.Pool{New: func() any { return new(transferBuffer) }}

type job struct {
	directBefore                                                     string
	edit                                                             bool
	ID, UID, Volume, Path, Policy, State, Target, Stamp, Destination string
	Size, Mtime, Chunk, TTL, Finished                                int64
}

func (j job) part() string       { return stage + "-part-" + j.ID }
func (j job) count() int         { return int((j.Size + j.Chunk - 1) / j.Chunk) }
func (j job) length(i int) int64 { return min(j.Chunk, j.Size-int64(i)*j.Chunk) }
func stamp(st fs.FileInfo) string {
	// The persisted stamp is inode:size:mtime, including signed Unix nanoseconds.
	var buf [64]byte
	b := strconv.AppendUint(buf[:0], uint64(st.Sys().(*syscall.Stat_t).Ino), 10)
	b = strconv.AppendInt(append(b, ':'), st.Size(), 10)
	return string(strconv.AppendInt(append(b, ':'), st.ModTime().UnixNano(), 10))
}
func (s *Server) load(id string) job {
	var j job
	check(s.db.QueryRow("SELECT id,uid,vid,path,policy,state,target,stamp,size,mtime,chunk,ttl,finished,coalesce((SELECT destination FROM upload_routes WHERE id=uploads.id),path) FROM uploads WHERE id=?", id).Scan(&j.ID, &j.UID, &j.Volume, &j.Path, &j.Policy, &j.State, &j.Target, &j.Stamp, &j.Size, &j.Mtime, &j.Chunk, &j.TTL, &j.Finished, &j.Destination))
	return j
}
func (s *Server) owned(u user, id string, rights int) (job, volume) {
	j := s.load(id)
	require(j.UID == u.ID && j.Policy != "guest" && j.Policy != "extract" && j.State != "guest", 404, "Not found")
	if j.State == "publishing" {
		require(!s.exists("SELECT 1 FROM transient_uploads WHERE id=?", id), 404, "Not found")
	}
	v := s.access(u, j.Volume, rights)
	j.checkAccess(v, rights)
	return j, v
}
func (j job) checkAccess(v volume, rights int) {
	require(v.permits(j.Path, rights) && v.permits(j.Destination, rights) && (j.Target == "" || v.permits(j.Target, rights)), 403, "Folder permission denied")
}

// Striped job locks let unrelated writes proceed during network reads and integrity scans.
func (s *Server) lockFor(id string) *sync.RWMutex {
	b := sha256.Sum256([]byte(id))
	return &s.jobs[b[0]]
}
func (s *Server) transferRoutes() {
	s.verifySlots = make(chan struct{}, 3)
	s.route("GET /api/v1/transfers/stats", s.transferStats)
	s.storageRoute("POST /api/v1/uploads/plan", s.planUploads)
	s.storageRoute("POST /api/v1/uploads/cancel", s.cancelUploads)
	s.storageRoute("POST /api/v1/uploads", s.start)
	s.storageRoute("GET /api/v1/uploads", func(w http.ResponseWriter, r *http.Request, u user) {
		out := []object{}
		for _, v := range s.volumes(u) {
			if v.Rights&Write == 0 {
				continue
			}
			for _, row := range s.rows(`SELECT id,vid,path,target,size,chunk,mtime,state,finished,ttl,coalesce((SELECT destination FROM upload_routes WHERE id=uploads.id),path) destination,
    coalesce((SELECT sum(min(chunk,size-n*chunk)) FROM parts p WHERE p.id=uploads.id),0) AS received,created,
    coalesce((SELECT version FROM upload_activity WHERE id=uploads.id),0) AS version
    FROM uploads WHERE uid=? AND vid=? AND policy<>'guest' AND state IN ('active','done','publishing')
    AND NOT EXISTS (SELECT 1 FROM transient_uploads WHERE id=uploads.id) ORDER BY state,created DESC LIMIT 500`, u.ID, v.ID) {
				if v.permits(row["path"].(string), Write) && v.permits(row["target"].(string), Write) && v.permits(row["destination"].(string), Write) {
					out = append(out, row)
				}
			}
		}
		respond(w, out)
	})
	s.storageRoute("GET /api/v1/uploads/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		j, _ := s.owned(u, r.PathValue("id"), Write)
		// Probe one delayed PUT without enumerating the whole manifest.
		// A writer may still be reading, syncing or recording the chunk.
		if q := r.URL.Query(); q.Has("chunk") {
			s.chunkStatus(w, j, q.Get("chunk"))
			return
		}
		respond(w, s.status(j))
	})
	s.storageRoute("PUT /api/v1/uploads/{id}/{index}", s.put)
	s.storageRoute("POST /api/v1/uploads/{id}/finish", s.finish)
	s.storageRoute("POST /api/v1/uploads/{id}/touch", s.touchUpload)
	s.storageRoute("DELETE /api/v1/uploads/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		lock := s.lockFor(r.PathValue("id"))
		lock.Lock()
		defer lock.Unlock()
		s.mu.Lock()
		defer s.mu.Unlock()
		j, v := s.owned(u, r.PathValue("id"), Write)
		switch j.State {
		case "active":
			run(s.db, "UPDATE uploads SET state='abandoned' WHERE id=?", j.ID)
			removePart(v, j)
			run(s.db, "DELETE FROM uploads WHERE id=?", j.ID)
			s.Logger().Info("Upload cancelled", "upload", logID(j.ID), "actor", logID(j.UID))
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
func removeStage(root *os.Root, j job) error {
	if j.Policy == "extract" {
		return root.RemoveAll(j.part())
	}
	if err := root.Remove(j.part()); !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func removePart(v volume, j job) {
	check(removeStage(v.Root, j))
}

// Only discard stages this operation created. If unlink fails, retain the
// path for maintenance without holding quota. A publishing row must survive
// until recovery has compared the destination against the journal.
func (s *Server) cleanupTransient(root *os.Root, j job, created bool) {
	query := "DELETE FROM uploads WHERE id=? AND state='guest'"
	if created && s.ownedStage(root, j) {
		if err := removeStage(root, j); err != nil {
			s.Logger().Error("Staging cleanup failed", "upload", logID(j.ID), "reason", logReason(err))
			query = "UPDATE uploads SET state='abandoned' WHERE id=? AND state='guest'"
		}
	}
	if _, err := s.db.Exec(query, j.ID); err != nil {
		s.Logger().Error("Staging reservation cleanup failed", "upload", logID(j.ID), "reason", logReason(err))
	}
}

// The (id,n) primary key lets us walk gaps in order.
func (s *Server) missingChunks(j job) []int {
	missing := []int{}
	count := j.count()
	if count == 0 {
		return missing
	}
	var next, n int
	for row := range s.query("SELECT n FROM parts WHERE id=? ORDER BY n", j.ID) {
		check(row.Scan(&n))
		require(n >= next && n < count, 409, "Invalid upload progress")
		for ; next < n; next++ {
			missing = append(missing, next)
		}
		next = n + 1
	}
	// Usually all remaining chunks are missing on a fresh upload.
	missing = slices.Grow(missing, count-next)
	for ; next < count; next++ {
		missing = append(missing, next)
	}
	return missing
}
func (s *Server) chunkStatus(w http.ResponseWriter, j job, index string) {
	n, err := strconv.Atoi(index)
	require(err == nil && n >= 0 && n < j.count(), 400, "Invalid chunk")
	_, writing := s.chunkWrites.Load(chunkKey{j.ID, n})
	var state string
	var confirmed bool
	var version int64
	check(s.db.QueryRow(`SELECT state, state='done' OR (state='active' AND EXISTS
 (SELECT 1 FROM parts WHERE id=uploads.id AND n=?)),
 coalesce((SELECT version FROM upload_activity WHERE id=uploads.id),0)
 FROM uploads WHERE id=?`, n, j.ID).Scan(&state, &confirmed, &version))
	respond(w, object{"id": j.ID, "state": state, "confirmed": confirmed, "writing": writing, "version": version})
}

func (s *Server) status(j job) object {
	missing := []int{}
	if j.State == "active" {
		missing = s.missingChunks(j)
	}
	out := object{"id": j.ID, "missing": missing, "state": j.State, "target": j.Target}
	if j.State == "active" && j.Policy != "guest" {
		var version int64
		check(s.db.QueryRow("SELECT coalesce((SELECT version FROM upload_activity WHERE id=?),0)", j.ID).Scan(&version))
		out["version"] = version
	}
	return out
}
func (s *Server) start(w http.ResponseWriter, r *http.Request, u user) {
	expected := r.URL.Query().Get("resume")
	if expected != "" {
		lock := s.lockFor(expected)
		lock.RLock()
		defer lock.RUnlock()
	}
	start := r.Header.Get("X-Lunaris-Start")
	if start != "" {
		validateStart(start)
	}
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
	current := s.revalidate(r, u)
	v := s.access(current, in.Volume, Write)
	require(v.RulesRevision == initial.RulesRevision && v.permits(in.Path, Write), 403, "Drive access changed")
	id := s.resolveStart(u.ID, in, key, expected, start)
	if id != "" {
		j := s.load(id)
		j.checkAccess(v, Write)
		if r.URL.Query().Get("strict") == "1" || in.Review != "" {
			require(j.Policy == in.Policy && j.TTL == in.TTL && j.Destination == candidate.Path, 409, "Existing upload has different conflict or expiry settings")
		}
		if j.State == "publishing" {
			s.recoverOne(v, j)
			j = s.load(id)
		}
		if j.State == "done" {
			// The old review describes the file before publication. Check
			// the result instead when replaying a lost response.
			st := v.inspect(j.Target, true)
			require(st != nil && st.Mode().IsRegular() && stamp(st) == j.Stamp, 409, "Published file missing or changed")
		} else {
			s.checkReview(v, candidate.Path, in.Policy, in.Review)
			if replaces(j.Policy) {
				s.guardDAV(v, j.Destination, false)
			}
			s.admitUpload(r.Context(), current, v, j.Size, j.ID)
			s.ensurePart(v, j)
			s.tx(func(t *sql.Tx) {
				rememberStart(t, u.ID, start, id)
				advanceUpload(t, id, start)
			})
			s.Logger().Info("Upload resumed", "upload", logID(id), "actor", logID(u.ID), "bytes", j.Size)
		}
		respond(w, s.status(j))
		return
	}
	s.checkReview(v, candidate.Path, in.Policy, in.Review)
	existing := v.inspect(candidate.Path, true)
	require(!replaces(in.Policy) && in.TTL == 0 || v.permits(candidate.Path, Delete), 403, "Delete access required for replace or expiration")
	if in.Policy == "newer" || in.Policy == "different" {
		require(v.permits(candidate.Path, List|Read), 403, "List and Read access required to compare files")
	}
	if existing != nil {
		require(in.Policy != "fail" && (!replaces(in.Policy) || !existing.IsDir()), 409, "Destination exists")
		if !existing.IsDir() && v.permits(candidate.Path, List|Read) && (same == stamp(existing) || (in.Policy == "newer" && existing.ModTime().UnixMilli() >= in.Mtime)) {
			s.Logger().Info("Upload skipped", "actor", logID(u.ID), "bytes", in.Size, "identical", same == stamp(existing))
			respond(w, object{"id": "", "missing": []int{}, "state": "done", "target": candidate.Path, "skipped": true, "identical": same == stamp(existing)})
			return
		}
	}
	if replaces(in.Policy) {
		s.guardDAV(v, candidate.Path, false)
	}
	s.admitUpload(r.Context(), current, v, in.Size, "")
	id = token()
	registered := now()
	// Cap random verification lookups at 16 KiB per request even for multi-TiB files.
	s.tx(func(t *sql.Tx) {
		insertManifest(t, id, u.ID, v.ID, in, hashes, key)
		run(t, "INSERT INTO transfer_jobs(id) VALUES(?)", id)
		run(t, "INSERT INTO upload_activity(id,touched,request) VALUES(?,?,?)", id, registered, start)
		rememberStart(t, u.ID, start, id)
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
	s.Logger().Info("Upload started", "upload", logID(id), "actor", logID(u.ID), "bytes", j.Size, "chunks", j.count())
	if v.Rights&Read != 0 {
		s.reuse(r.Context(), v, j, key, hashes)
	}
	s.ensurePart(v, j)
	// Verifying a large reuse source can take most of an idle window.
	if now() > registered {
		run(s.db, "UPDATE upload_activity SET touched=? WHERE id=?", now(), id)
	}
	respond(w, s.status(j))
}
func (s *Server) ensurePart(v volume, j job) {
	st, e := v.Root.Lstat(j.part())
	if e == nil && linkCount(st) > 1 {
		var n int
		check(s.db.QueryRow("SELECT count(*) FROM parts WHERE id=?", j.ID).Scan(&n))
		if n != j.count() {
			removePart(v, j)
			e = fs.ErrNotExist
		}
	}
	if errors.Is(e, fs.ErrNotExist) {
		run(s.db, "DELETE FROM parts WHERE id=?", j.ID)
		f := checked(v.Root.OpenFile(j.part(), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600))
		check(f.Close())
	} else {
		check(e)
		require(st.Mode().IsRegular(), 409, "Invalid staging file")
	}
}

// Reuse this principal's own uploads and unowned, indexed regular files in
// the same readable volume. Never reuse an upload attributed to another user.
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
	f := checked(v.Root.Open(src))
	defer f.Close()
	opened := checked(f.Stat())
	if !os.SameFile(st, opened) || stamp(opened) != want || len(j.verify(ctx, f, hashes)) != 0 {
		return
	}
	if !s.reusePart(ctx, v, j, src, f, opened) {
		return // The source shrank. No chunks can be acknowledged.
	}
	// Record all verified chunks together. Each still fires live_progress.
	s.tx(func(t *sql.Tx) {
		run(t, `WITH RECURSIVE chunks(n) AS (
 SELECT 0 WHERE ?1>0 UNION ALL SELECT n+1 FROM chunks WHERE n+1<?1)
 INSERT INTO parts(id,n) SELECT ?2,n FROM chunks`, j.count(), j.ID)
	})
}

func (s *Server) put(w http.ResponseWriter, r *http.Request, u user) {
	b := s.limits(u.ID).up.upload(w, r)
	defer b.up.streams.Add(-1)
	start := time.Now()
	record := func(db executor) {
		transferUsage(db, u.ID, b.bytes, 0, max(1, time.Since(start).Milliseconds()), 0, 0, 0)
	}
	// Successful PUTs record usage in the chunk transaction. Count bytes
	// consumed by failed attempts too, including a rolled-back transaction.
	committed := false
	defer func() {
		if !committed && b.bytes > 0 {
			record(s.db)
		}
	}()
	id := r.PathValue("id")
	n, err := strconv.Atoi(r.PathValue("index"))
	require(err == nil, 400, "Invalid chunk")
	lock := s.lockFor(id)
	lock.RLock()
	defer lock.RUnlock()
	j, v := s.owned(u, id, Write)
	require(j.State == "active" && n >= 0 && n < j.count(), 409, "Unexpected chunk")
	logUploadChunk(w, j, n)
	s.checkReservation(r.Context(), u, v, j)
	var version int64
	defer func() {
		// Interrupted attempts should still renew the inactivity window.
		if !committed {
			run(s.db, "UPDATE upload_activity SET touched=? WHERE id=?", now(), id)
		}
	}()
	s.writeChunk(b, v, j, n, func() {
		current := s.revalidate(r, u)
		v = s.access(current, j.Volume, Write)
		require(v.permits(j.Destination, Write) && v.permits(j.Path, Write), 403, "Folder permission denied")
		s.checkReservation(r.Context(), current, v, j)
	}, func(t *sql.Tx) {
		record(t)
		version = advanceUpload(t, id, "")
	})
	committed = true
	if version == 0 {
		// Repeated PUT of an already acknowledged chunk.
		version = advanceUpload(s.db, id, "")
	}
	w.Header().Set("X-Lunaris-Upload-Version", strconv.FormatInt(version, 10))
	respond(w, true)
}

type uploadBuffer struct {
	mu  sync.Mutex
	out *bufio.Writer
}

// Batch short reads from the proxy into larger writes and hashes.
// Borrow a larger buffer only when free, never queue uploads behind it.
func (s *Server) copyChunk(dst io.Writer, src io.Reader, size int64) (int64, error) {
	const block = 512 << 10
	var out *bufio.Writer
	if s.Config.Listen.Socket != "" && size >= block {
		for i := range s.uploadBuffers {
			b := &s.uploadBuffers[i]
			if !b.mu.TryLock() {
				continue
			}
			defer b.mu.Unlock()
			if b.out == nil {
				b.out = bufio.NewWriterSize(dst, block)
			} else {
				b.out.Reset(dst)
			}
			out = b.out
			defer out.Reset(io.Discard)
			break
		}
	}
	if out == nil {
		out = bufio.NewWriterSize(dst, int(min(size, 128<<10)))
	}
	n, err := out.ReadFrom(io.LimitReader(src, size))
	if err == nil {
		err = out.Flush()
	}
	return n, err
}

type chunkKey struct {
	id string
	n  int
}

// A PUT holds this slot while reading the request body. Only another
// attempt at the same offset should wait for a slow or interrupted client.
func (s *Server) lockChunk(ctx context.Context, key chunkKey) func() {
	done := make(chan struct{})
	for {
		check(ctx.Err())
		active, busy := s.chunkWrites.LoadOrStore(key, done)
		if !busy {
			return func() {
				s.chunkWrites.Delete(key)
				close(done)
			}
		}
		select {
		case <-active.(chan struct{}):
		case <-ctx.Done():
			check(ctx.Err())
		}
	}
}

func (s *Server) writeChunk(body *pacedBody, v volume, j job, n int, reauthorize func(), record func(*sql.Tx)) {
	id := j.ID
	unlock := s.lockChunk(body.ctx, chunkKey{id, n})
	defer unlock()
	var want string
	var done bool
	check(s.db.QueryRow("SELECT substr(CAST(hashes AS BLOB),?,64),EXISTS(SELECT 1 FROM parts WHERE id=? AND n=?) FROM hashpages WHERE id=? AND page=?", (n%256)*64+1, id, n, id, n/256).Scan(&want, &done))
	if done {
		return
	}
	st, e := v.Root.Lstat(j.part())
	check(e)
	require(safePart(st), 409, "Staging file changed")
	f, e := v.Root.OpenFile(j.part(), os.O_WRONLY, 0)
	check(e)
	defer f.Close()
	size := j.length(n)
	h := sha256.New()
	// Release dead connections without imposing a total time limit on
	// slow transfers. The body renews this deadline as bytes arrive.
	body.idle = time.Minute
	body.renewDeadline()
	copied, e := s.copyChunk(io.MultiWriter(io.NewOffsetWriter(f, int64(n)*j.Chunk), h), body, size)
	// Leave the deadline in place on a short or timed-out body. Otherwise
	// net/http can block draining it before returning the retry response.
	const corrupt = "Corrupt chunk. Retry transfer."
	require(e == nil && copied == size, 422, corrupt)
	var tail [1]byte
	_, end := body.Read(tail[:])
	require(end == io.EOF, 422, corrupt)
	_ = body.control.SetReadDeadline(time.Time{})
	var digest chunkDigest
	require(string(digest.encode(h)) == want, 422, corrupt)
	check(f.Sync())
	reauthorize()
	s.tx(func(t *sql.Tx) {
		// A bulk cancellation may have committed during the network read.
		res := run(t, "INSERT INTO parts SELECT id,? FROM uploads WHERE id=? AND state='active'", n, id)
		require(rowsAffected(res) == 1, 409, "Upload unavailable")
		run(t, "UPDATE transfer_jobs SET sent=sent+? WHERE id=?", size, id)
		record(t)
	})
}
func (j job) verify(ctx context.Context, f *os.File, hashes string) []int {
	bad, err := j.verifyRange(ctx, f, hashes, 0, j.count())
	check(err)
	return bad
}

// Split only the final scan of a large upload. Each worker reads a contiguous
// range of chunks. Concurrent finishes share a bounded set of extra workers
// and can always make progress on the request goroutine alone.
func (s *Server) verifyUpload(ctx context.Context, j job, f *os.File, hashes string) []int {
	count := j.count()
	require(len(hashes) == count*64, 500, "Invalid upload hashes")
	limit := min(runtime.GOMAXPROCS(0), count, int(j.Size/(8<<20)))
	workers := 1
reserve:
	for workers < limit {
		select {
		case s.verifySlots <- struct{}{}:
			workers++
		default:
			break reserve
		}
	}
	if workers == 1 {
		return j.verify(ctx, f, hashes)
	}

	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	parts := make([][]int, workers)
	scan := func(i int) {
		bad, err := j.verifyRange(ctx, f, hashes, i*count/workers, (i+1)*count/workers)
		if err != nil {
			cancel(err)
		}
		parts[i] = bad
	}
	var group sync.WaitGroup
	for i := 1; i < workers; i++ {
		group.Go(func() {
			defer func() { <-s.verifySlots }()
			scan(i)
		})
	}
	scan(0)
	group.Wait()
	check(context.Cause(ctx))
	return slices.Concat(parts...)
}

func (j job) verifyRange(ctx context.Context, f *os.File, hashes string, first, end int) ([]int, error) {
	bad := []int{}
	if first >= end {
		return bad, nil
	}
	buf := transferBuffers.Get().(*transferBuffer)
	defer transferBuffers.Put(buf)
	var digest chunkDigest
	h := sha256.New()
	for n := first; n < end; n++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		h.Reset()
		size := j.length(n)
		got, e := io.CopyBuffer(h, io.NewSectionReader(f, int64(n)*j.Chunk, size), buf[:])
		if e != nil {
			return nil, e
		}
		if got != size || string(digest.encode(h)) != hashes[n*64:n*64+64] {
			bad = append(bad, n)
		}
	}
	return bad, nil
}
func (s *Server) finish(w http.ResponseWriter, r *http.Request, u user) {
	defer s.verifications.acquire(r.Context())()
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
	advanceUpload(s.db, j.ID, "")
	verificationStarted := now()
	defer func() {
		if now()-verificationStarted >= 60 {
			run(s.db, "UPDATE upload_activity SET touched=? WHERE id=?", now(), j.ID)
		}
	}()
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
	stageInfo, e := v.Root.Lstat(j.part())
	check(e)
	require(stageInfo.Mode().IsRegular(), 409, "Invalid staging file")
	f, e := v.Root.Open(j.part())
	check(e)
	defer f.Close()
	info, e := f.Stat()
	check(e)
	require(os.SameFile(info, stageInfo), 409, "Staging file changed")
	bad := s.verifyUpload(r.Context(), j, f, hashes)
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.revalidate(r, u)
	// Bulk cancellation takes mu without waiting for verification. Only
	// the winner of this lock can commit a cancellation or publication.
	require(s.exists("SELECT 1 FROM uploads WHERE id=? AND state='active'", j.ID), 409, "Upload unavailable")
	v = s.access(current, j.Volume, Write)
	require(!replaces(j.Policy) && j.TTL == 0 || v.permits(j.Destination, Delete), 403, "Delete permission required")
	if j.Policy == "different" || j.Policy == "newer" {
		require(v.permits(j.Destination, List|Read), 403, "List and Read access required to compare files")
	}
	if s.repairParts(v, j, info, bad) {
		respond(w, s.status(j))
		return
	}
	s.publishVerified(r.Context(), current, v, j, f, info, hashes)
	respond(w, s.status(s.load(j.ID)))
}

// A truncated part can keep its verified chunks. An oversized part cannot
// shrink on retry, and a linked part must never be written through.
func (s *Server) repairParts(v volume, j job, info fs.FileInfo, bad []int) bool {
	if len(bad) == 0 && info.Size() == j.Size {
		return false
	}
	s.Logger().Warn("Upload verification requires retry", "upload", logID(j.ID), "bad_chunks", len(bad), "expected_bytes", j.Size, "actual_bytes", info.Size())
	if linkCount(info) > 1 || info.Size() > j.Size {
		removePart(v, j)
		s.ensurePart(v, j)
	} else {
		s.tx(func(t *sql.Tx) {
			for page := range slices.Chunk(bad, 256) {
				run(t, "DELETE FROM parts WHERE id=? AND n IN (SELECT value FROM json_each(?))", j.ID, jsonText(page))
			}
		})
	}
	return true
}

// The name being published must still refer to the verified file.
func (j job) checkStage(v volume, info fs.FileInfo, linked bool) {
	live := checked(v.Root.Lstat(j.part()))
	require(os.SameFile(info, live) && stamp(info) == stamp(live) && live.Size() == j.Size, 409, "Staging file changed")
	require(linkCount(live) == linkCount(info) && (linked || linkCount(live) == 1), 409, "Staging links changed")
}

// Publish only after verifying the staged bytes and rechecking access.
// Caller holds rootsMu and mu. Keep the journal in sync with publication.
func (s *Server) publishVerified(ctx context.Context, u user, v volume, j job, f *os.File, info fs.FileInfo, hashes string) {
	s.admitUpload(ctx, u, v, j.Size, j.ID)
	if j.Destination != "" {
		j.Path = j.Destination
	}
	target := j.Path
	if replaces(j.Policy) {
		s.guardDAV(v, target, false)
	}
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
	s.guardPaths(ctx, v, target)
	linked := linkCount(info) > 1
	if linked {
		require(hashes != "" || j.Size == 0, 409, "Unexpected linked staging file")
		if overwriting || !s.mayLinkUpload(v, j, target, info, linkCount(info)-1) {
			f, info = s.detachLinkedPart(ctx, v, j, f, info, hashes)
			defer f.Close()
			linked = false
		}
	}
	j.checkStage(v, info, linked)
	check(v.Root.MkdirAll(path.Dir(target), 0750))
	if !linked {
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
		run(s.db, "UPDATE uploads SET state=? WHERE id=?", j.State, j.ID)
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
	var size, reused int64
	s.tx(func(t *sql.Tx) {
		run(t, "UPDATE retained SET state='stored',job='' WHERE job=? AND state='copying'", id)
		check(t.QueryRow("SELECT target,uid,size FROM uploads WHERE id=?", id).Scan(&target, &uid, &size))
		if j.directBefore != "" {
			st := checked(v.Root.Lstat(target))
			fid := fileID(t, v.ID, target)
			run(t, "DELETE FROM share_mail WHERE kind='transfer' AND share IN (SELECT share FROM ownership_offers WHERE fid=?)", fid)
			run(t, "DELETE FROM ownership_offers WHERE fid=?", fid)
			run(t, "UPDATE direct_shares SET identity=? WHERE fid=? AND uid=? AND identity=?", linkIdentity(st), fid, uid, j.directBefore)
		}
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
			// A resumable submission must count once even when recovery,
			// rather than the original finish handler, records publication.
			var share string
			if scanOptional(t.QueryRow("UPDATE guest_jobs SET done=?,touched=? WHERE id=? RETURNING share", guestPublished, now(), id), &share) {
				recordVisit(t, share, 0, 0, 1)
			}
			run(t, "DELETE FROM uploads WHERE id=?", id)
			return
		}
		run(t, "DELETE FROM transient_uploads WHERE id=?", id)
		run(t, "DELETE FROM upload_activity WHERE id=?", id)
		var sent int64
		if scanOptional(t.QueryRow("SELECT sent FROM transfer_jobs WHERE id=?", id), &sent) {
			reused = max(0, size-sent)
			transferUsage(t, uid, 0, 0, 0, 0, size, reused)
			run(t, "DELETE FROM transfer_jobs WHERE id=?", id)
			run(t, "UPDATE upload_starts SET expires=? WHERE id=?", now()+86400, id)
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
	} else {
		s.Logger().Info("Upload completed", "upload", logID(id), "actor", logID(uid), "bytes", size, "reused_bytes", reused)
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
	// A mounted write or text edit cannot be resumed without the original
	// destination precondition. Only resumable transfers can return to active.
	if (j.Policy == "guest" && !s.exists("SELECT 1 FROM guest_jobs WHERE id=?", j.ID)) ||
		s.exists("SELECT 1 FROM transient_uploads WHERE id=?", j.ID) {
		run(s.db, "UPDATE uploads SET state='abandoned' WHERE id=?", j.ID)
		removePart(v, j)
		run(s.db, "DELETE FROM uploads WHERE id=?", j.ID)
		return
	}
	s.ensurePart(v, j)
	s.tx(func(t *sql.Tx) {
		run(t, "UPDATE uploads SET state='active' WHERE id=?", j.ID)
		advanceUpload(t, j.ID, "")
	})
}
func (s *Server) erase(v volume, j job, expired bool) {
	st := v.inspect(j.Target, true)
	if st != nil && stamp(st) == j.Stamp && !st.IsDir() {
		if expired {
			if s.davLocked(v, j.Target, false) {
				return // Retry at the next sweep, including the stamp check.
			}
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
			s.Logger().Error("Maintenance failed", "kind", kind, "reason", logReason(e))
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
			s.Logger().Error("Maintenance failed", "reason", logReason(e))
		}
	}()
	s.attempts.Clear()
	s.maintain("WebDAV locks", func() {
		if len(s.protocols.locks) != 0 {
			s.loadDAVLocks()
		}
	})
	s.trimFinderMetadata()
	run(s.db, "DELETE FROM audit_log WHERE at<? OR id<=(SELECT max(id)-100000 FROM audit_log)", now()-90*86400)
	run(s.db, "DELETE FROM transfer_usage WHERE day<?", transferDay()-29)
	s.expireGuestJobs()
	s.expireIdleUploads()
	run(s.db, "DELETE FROM recent_uploads WHERE finished<?", now()-30*86400)
	run(s.db, "DELETE FROM live_jobs WHERE touched<? AND id IN (SELECT id FROM uploads WHERE state<>'active')", now()-86400)
	s.recoverFileChanges()
	s.sweepHistory()
	run(s.db, "DELETE FROM undo_steps WHERE expires<=?", now())
	run(s.db, "DELETE FROM admissions WHERE created<=?", now()-3600)
	run(s.db, `DELETE FROM upload_starts WHERE expires<=? AND NOT EXISTS
 (SELECT 1 FROM upload_activity a WHERE a.id=upload_starts.id AND a.request=upload_starts.request)`, now())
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
				lock := s.lockFor(j.ID)
				if !lock.TryLock() {
					return // A chunk or verification still owns the part.
				}
				defer lock.Unlock()
				if s.ownedStage(v.Root, j) {
					removePart(v, j)
				}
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

// Text edits and mounted writes share the publication journal with uploads.
// Preserve their non-resumable origin across the transition to publishing.
func insertTransient(t *sql.Tx, j job, hashes string) {
	in := manifest{Path: j.Path, Size: j.Size, Chunk: j.Chunk, Mtime: j.Mtime, Policy: j.Policy}
	insertManifest(t, j.ID, j.UID, j.Volume, in, hashes, manifestKey(j.Size, j.Chunk, hashes))
	run(t, "UPDATE uploads SET state='guest' WHERE id=?", j.ID)
	run(t, "INSERT INTO transient_uploads VALUES(?)", j.ID)
}
