package server

import (
	"bufio"
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type bundleFile struct {
	file *os.File
	job  *work
	next int64
}

func (b *bundleFile) Write(data []byte) (int, error) {
	if b.job.bytes >= b.next {
		var stat syscall.Statfs_t
		check(syscall.Fstatfs(int(b.file.Fd()), &stat))
		require(int64(stat.Bavail)*int64(stat.Bsize) > 512<<20, 507, "Insufficient space on the server data disk")
		b.next = b.job.bytes + (8 << 20)
	}
	n, e := b.file.Write(data)
	b.job.add(n)
	return n, e
}
func (s *Server) bundlePath(id string) string {
	_, e := hex.DecodeString(id)
	require(e == nil && len(id) == 48, 404, "Archive not found")
	return filepath.Join(s.Config.Data, "prepared", id)
}
func (s *Server) removeBundle(id string) {
	name := s.bundlePath(id)
	os.Remove(name)
	os.Remove(name + ".entries")
}

// Remove interrupted writes and data left by a deleted account. Only the
// queue worker writes bundles, so no live writer races this sweep.
func (s *Server) pruneBundles() {
	dir := filepath.Join(s.Config.Data, "prepared")
	entries, e := os.ReadDir(dir)
	if os.IsNotExist(e) {
		return
	}
	check(e)
	keep := map[string]bool{}
	for _, id := range s.textColumn("SELECT id FROM background_jobs WHERE kind='archive' AND state='done'") {
		keep[id] = true
	}
	for _, entry := range entries {
		id := strings.TrimSuffix(entry.Name(), ".entries")
		if _, e := hex.DecodeString(id); e == nil && len(id) == 48 && !keep[id] {
			os.Remove(filepath.Join(dir, entry.Name()))
		}
	}
}

type bundleEntry struct {
	Path, Stamp string
	Changed     int64
}

func bundled(p string, st fs.FileInfo) bundleEntry {
	return bundleEntry{p, stamp(st), thumbnailChangeTime(st.Sys().(*syscall.Stat_t))}
}
func (j *work) prepareBundle(ctx context.Context, u user) {
	s := j.s
	op := j.plan.Operation
	v := s.access(u, op.Volume, List|Read)
	for i, p := range op.Paths {
		require(stamp(v.inspect(p, false)) == j.plan.Identities[i], 409, "Source changed. Select the files again.")
	}
	select {
	case s.compressors <- struct{}{}:
		defer func() { <-s.compressors }()
	case <-ctx.Done():
		check(ctx.Err())
	}
	name := s.bundlePath(j.id)
	check(os.MkdirAll(filepath.Dir(name), 0700))
	s.removeBundle(j.id)
	ready := false
	defer func() {
		if !ready {
			s.removeBundle(j.id)
		}
	}()
	out, e := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	check(e)
	defer out.Close()
	manifest, e := os.OpenFile(name+".entries", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	check(e)
	defer manifest.Close()
	buf := bufio.NewWriter(manifest)
	records := json.NewEncoder(buf)
	archive := &bundleFile{file: out, job: j}
	dst := bufio.NewWriterSize(archive, 128<<10)
	encodeBundle(ctx, dst, v, op.Paths, "", op.Format, func(p string, st fs.FileInfo) { check(records.Encode(bundled(p, st))) })
	check(ctx.Err())
	check(buf.Flush())
	check(dst.Flush())
	check(out.Sync())
	check(manifest.Sync())
	check(out.Close())
	check(manifest.Close())
	ready = true
}

func (s *Server) downloadBundle(w http.ResponseWriter, r *http.Request, u user) {
	id := r.PathValue("id")
	var raw, label string
	var size, updated int64
	check(s.db.QueryRow("SELECT spec,label,bytes,updated FROM background_jobs WHERE id=? AND uid=? AND state='done' AND kind='archive' AND updated>?", id, u.ID, now()-86400).Scan(&raw, &label, &size, &updated))
	var plan taskPlan
	check(json.Unmarshal([]byte(raw), &plan))
	v := s.access(u, plan.Operation.Volume, List|Read)
	name := s.bundlePath(id)
	f, e := os.Open(name)
	check(e)
	defer f.Close()
	st, e := f.Stat()
	check(e)
	require(st.Mode().IsRegular() && st.Size() == size, 409, "Prepare this archive again")
	manifest, e := os.Open(name + ".entries")
	check(e)
	defer manifest.Close()
	dec := json.NewDecoder(bufio.NewReader(manifest))
	// Revalidate every included path, even on Range requests. A top-level
	// check alone would allow a revoked subfolder to leak into a resumed ZIP.
	count := 0
	for {
		check(r.Context().Err())
		var entry bundleEntry
		e := dec.Decode(&entry)
		if e == io.EOF {
			break
		}
		check(e)
		require(bundled(entry.Path, v.inspect(entry.Path, false)) == entry, 409, "Contents changed. Prepare this archive again.")
		count++
	}
	require(count > 0, 409, "Prepare this archive again")
	w.Header().Set("Content-Type", archiveType(plan.Operation.Format))
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": label}))
	w.Header().Set("ETag", `"`+id+`"`)
	if r.Method != "HEAD" {
		s.auditFile(v, u.ID, "Download prepared archive", "", "")
	}
	http.ServeContent(w, r, label, time.Unix(updated, 0), f)
}
