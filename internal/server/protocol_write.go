package server

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"hash"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"syscall"
	"time"
)

type mountWriteOptions struct {
	create, truncate, exclusive, appendOnly, readable bool
	size                                              int64 // -1 for streaming or SFTP
	headers                                           http.Header
}

// Never expose an open write at its destination. A transient reservation is
// invisible to resumable API clients and abandoned on restart. Only a clean
// close can promote the staged bytes to a verified upload.
type mountWriter struct {
	cap *bandwidth
	mount
	ctx context.Context
	mountWriteOptions
	job                  job
	root                 *os.Root
	file                 *os.File
	original, parent     string
	rights               int
	incoming             hash.Hash
	reserved, contiguous int64
	failed               bool
	mu                   sync.Mutex
	// SFTP pipelines WRITE packets. Bound the reorder buffer and reject
	// sparse writes and overlapping ranges instead of guessing at holes.
	pending map[int64][]byte
}

func (m mount) newWriter(ctx context.Context, name string, o mountWriteOptions) *mountWriter {
	vid, p := mountPath(name)
	require(p != "" && !strings.HasSuffix(name, "/"), 403, "Select a file")
	require(o.size >= -1 && o.size <= 8<<40, 413, "File is too large")
	w := &mountWriter{mount: m, ctx: ctx, mountWriteOptions: o, job: job{ID: token(), Path: p, Volume: vid, Policy: "fail"}, rights: Write, incoming: sha256.New(), pending: map[int64][]byte{}}
	if o.readable {
		w.rights |= Read
	}
	select {
	case m.s.protocols.writers <- struct{}{}:
	default:
		fail(503, "Too many active uploads")
	}
	ok := false
	defer func() {
		if !ok {
			w.cleanup()
		}
	}()
	var source *os.File
	m.withUser(ctx, true, func(u user) {
		v := m.access(u, vid, p, w.rights)
		dir := v.inspect(parent(p), false)
		require(dir.IsDir(), 409, "Missing parent folder")
		w.parent = linkIdentity(dir)
		st := v.inspect(p, true)
		davConditions(o.headers, st)
		w.reserved = max(o.size, 0)
		if st != nil {
			require(!o.exclusive, 412, "File already exists")
			require(st.Mode().IsRegular(), 409, "Cannot replace a folder")
			w.rights |= Delete
			if !o.truncate {
				w.rights |= Read
				require(st.Size() <= 8<<40, 413, "File is too large")
				w.reserved = st.Size()
			}
			m.access(u, vid, p, w.rights)
			w.original = linkIdentity(st)
			w.job.Policy = "replace"
		} else {
			require(o.create, 404, "File does not exist")
		}
		w.job.UID = u.ID
		if o.size >= 0 {
			m.s.admitUpload(ctx, u, v, w.reserved, "")
		} else {
			m.s.admitGrowth(ctx, u, v, w.reserved, "")
		}
		run(m.s.db, `INSERT INTO uploads(id,uid,vid,path,size,mtime,chunk,hashes,key,policy,ttl,state,created)
VALUES(?,?,?,?,?,0,?,'','','guest',0,'guest',?)`, w.job.ID, u.ID, vid, p, w.reserved, indexChunk(w.reserved), now())
		var e error
		w.root, e = v.Root.OpenRoot(".")
		check(e)
		w.file, e = w.root.OpenFile(w.job.part(), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
		check(e)
		if st != nil && !o.truncate {
			source, e = v.Root.Open(p)
			check(e)
		}
	})
	if source != nil {
		defer source.Close()
		info, e := source.Stat()
		check(e)
		require(linkIdentity(info) == w.original, 409, "File changed")
		_, e = io.CopyN(w, source, info.Size())
		check(e)
	}
	w.cap = m.s.limits(w.job.UID)
	ok = true
	return w
}

func (w *mountWriter) cleanup() {
	defer func() { <-w.s.protocols.writers }()
	if w.file != nil {
		_ = w.file.Close()
		_ = w.root.Remove(w.job.part())
	}
	if w.root != nil {
		_ = w.root.Close()
	}
	// A publishing row must survive a crash between rename and completion.
	_, _ = w.s.db.Exec("DELETE FROM uploads WHERE id=? AND state IN ('guest','active')", w.job.ID)
}

func (w *mountWriter) reserve(total int64) {
	if total <= w.reserved {
		return
	}
	require(w.size < 0, 400, "Body larger than expected")
	w.withUser(w.ctx, true, func(u user) {
		v := w.access(u, w.job.Volume, w.job.Path, w.rights)
		// Reserve streaming uploads in windows. Retry the exact amount
		// when the next window would exceed a quota or maximum file size.
		next := (total + (1 << 20) - 1) &^ ((1 << 20) - 1)
		func() {
			defer func() {
				if e := recover(); e != nil {
					if f, ok := e.(fault); !ok || (f.Code != 413 && f.Code != 429 && f.Code != 507) || total == next {
						panic(e)
					}
					next = total
					w.s.admitGrowth(w.ctx, u, v, next, w.job.ID)
				}
			}()
			w.s.admitGrowth(w.ctx, u, v, next, w.job.ID)
		}()
		run(w.s.db, "UPDATE uploads SET size=? WHERE id=? AND state='guest'", next, w.job.ID)
		w.reserved = next
	})
}

func (w *mountWriter) Write(data []byte) (int, error) {
	return w.writeAt(data, w.contiguous)
}

func (w *mountWriter) writeAt(data []byte, off int64) (int, error) {
	check(w.ctx.Err())
	require(!w.failed, 409, "Upload failed")
	if w.appendOnly {
		off = w.contiguous
	}
	if len(data) == 0 {
		return 0, nil
	}
	end := off + int64(len(data))
	require(off >= w.contiguous && end > off && end <= 8<<40 && end-w.contiguous <= 8<<20, 400, "Unsupported write offset")
	for start, buf := range w.pending {
		require(end <= start || off >= start+int64(len(buf)), 400, "Overlapping write")
	}
	if w.cap != nil {
		up := w.cap.up.admin
		up.streams.Add(1)
		defer up.streams.Add(-1)
		check(up.wait(w.ctx, len(data)))
		up.bytes.Add(int64(len(data)))
	}
	w.reserve(end)
	st, e := w.file.Stat()
	check(e)
	require(st.Sys().(*syscall.Stat_t).Nlink == 1, 409, "Staging file changed")
	n, e := w.file.WriteAt(data, off)
	check(e)
	if off != w.contiguous {
		require(len(w.pending) < 512, 400, "Too many out-of-order writes")
		w.pending[off] = append([]byte(nil), data...)
		return n, nil
	}
	for len(data) > 0 {
		w.incoming.Write(data)
		w.contiguous += int64(len(data))
		data = w.pending[w.contiguous]
		delete(w.pending, w.contiguous)
	}
	return n, nil
}

func (w *mountWriter) publish() os.FileInfo {
	require(!w.failed && len(w.pending) == 0 && (w.size < 0 || w.size == w.contiguous), 400, "Incomplete upload")
	check(w.ctx.Err())
	j := w.job
	j.Size = w.contiguous
	j.Chunk = indexChunk(j.Size)
	check(w.file.Sync())
	info, e := w.file.Stat()
	check(e)
	require(info.Size() == j.Size, 409, "Staging file changed")
	// Verify against the hash of the actual received stream and derive the
	// same chunk manifest as the browser without another pass over the file.
	sum := sha256.New()
	var hashes strings.Builder
	hashes.Grow(j.count() * sha256.Size * 2)
	h := sha256.New()
	writer := io.MultiWriter(sum, h)
	buf := make([]byte, 256<<10)
	for i := range j.count() {
		check(w.ctx.Err())
		h.Reset()
		n, e := io.CopyBuffer(writer, io.NewSectionReader(w.file, int64(i)*j.Chunk, j.length(i)), buf)
		check(e)
		require(n == j.length(i), 422, "Incomplete staging file")
		hashes.WriteString(hex.EncodeToString(h.Sum(nil)))
	}
	require(subtle.ConstantTimeCompare(sum.Sum(nil), w.incoming.Sum(nil)) == 1, 422, "Staging file failed verification")
	key := manifestKey(j.Size, j.Chunk, hashes.String())
	lock := w.s.lockFor(j.ID)
	lock.Lock()
	defer lock.Unlock()
	w.withUser(w.ctx, true, func(u user) {
		v := w.access(u, j.Volume, j.Path, w.rights)
		require(u.ID == j.UID && linkIdentity(v.inspect(parent(j.Path), false)) == w.parent, 409, "Destination changed")
		st := v.inspect(j.Path, true)
		require(st == nil && w.original == "" || st != nil && linkIdentity(st) == w.original, 412, "Destination changed")
		stage, e := v.Root.Lstat(j.part())
		check(e)
		require(os.SameFile(stage, info) && stamp(stage) == stamp(info) && stage.Sys().(*syscall.Stat_t).Nlink == 1, 409, "Staging file changed")
		j.Mtime = time.Now().UnixMilli()
		w.s.tx(func(t *sql.Tx) {
			run(t, "DELETE FROM uploads WHERE id=? AND state='guest'", j.ID)
			insertManifest(t, j.ID, j.UID, j.Volume, manifest{Path: j.Path, Size: j.Size, Chunk: j.Chunk, Mtime: j.Mtime, Policy: j.Policy}, hashes.String(), key)
		})
		w.s.publishVerified(w.ctx, u, v, j, w.file, info, "")
		info, e = w.file.Stat()
		check(e)
	})
	return info
}
