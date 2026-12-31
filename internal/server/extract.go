package server

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/binary"
	"io"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/ulikunitz/xz"
)

const maxExpanded = 8 << 30
const maxMembers = 10000

type member struct {
	Path string `json:"path"`
	Dir  bool   `json:"dir"`
	Size int64  `json:"size"`
}
type extraction struct {
	Version, Name string
	Entries       []int
	Shared        bool
}
type archiveReader struct {
	ctx context.Context
	io.Reader
}

func (r archiveReader) Read(b []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(b)
}

// The ZIP directory is untrusted. Bound metadata reads before the standard
// reader allocates all entries, including ZIP64's preallocation hint.
type directoryReader struct {
	*os.File
	remaining int64
}

func (r *directoryReader) ReadAt(b []byte, off int64) (int, error) {
	if r.remaining < 0 {
		return r.File.ReadAt(b, off)
	}
	require(int64(len(b)) <= r.remaining, 413, "ZIP directory is too large")
	r.remaining -= int64(len(b))
	n, e := r.File.ReadAt(b, off)
	if n >= 56 && string(b[:4]) == "PK\x06\x06" {
		require(binary.LittleEndian.Uint64(b[32:40]) <= maxMembers, 413, "Too many archive entries")
	}
	return n, e
}

func archiveOK(e error)    { require(e == nil, 400, "Damaged or unsupported archive") }
func archiveLimit(ok bool) { require(ok, 413, "Archive exceeds safe expansion limits") }
func scanArchive(ctx context.Context, f *os.File, name string, size int64, wanted map[string]member, out *os.Root) []member {
	name = strings.ToLower(name)
	archiveLimit(size <= maxExpanded)
	limit := min(int64(maxExpanded), (64<<20)+size*200)
	seen := map[string]member{}
	var entries []member
	var total int64
	names := 0
	buf := make([]byte, 128<<10)
	add := func(p string, dir bool, n int64, open func() io.ReadCloser) {
		check(ctx.Err())
		if dir {
			p = strings.TrimSuffix(p, "/")
		}
		valid(p)
		require(p != "" && !strings.Contains(p, ":") && strings.IndexFunc(p, unicode.IsControl) < 0 && (!dir || n == 0), 400, "Unsafe archive entry")
		archiveLimit(strings.Count(p, "/") < 48 && n >= 0 && n <= limit-total && len(entries) < maxMembers)
		total += n
		names += len(p)
		archiveLimit(names <= 2<<20)
		item := member{p, dir, n}
		key := foldPath(p)
		previous, exists := seen[key]
		require(!exists || previous.Dir && previous.Path == p && dir && previous.Size < 0, 400, "Duplicate archive path")
		seen[key] = item
		for d := parent(p); d != ""; d = parent(d) {
			k := foldPath(d)
			if prev, ok := seen[k]; ok {
				require(prev.Dir && prev.Path == d, 400, "Conflicting archive paths")
				break
			}
			seen[k] = member{d, true, -1}
			archiveLimit(len(seen) <= maxMembers)
		}
		entries = append(entries, item)
		if expected, ok := wanted[p]; ok {
			require(expected == item, 409, "Archive changed")
			if dir {
				return
			}
			src := open()
			defer src.Close()
			file, e := out.OpenFile(p, os.O_WRONLY|os.O_EXCL|os.O_CREATE, 0640)
			check(e)
			defer file.Close()
			copied, e := io.CopyBuffer(struct{ io.Writer }{file}, io.LimitReader(progressReader{ctx, src}, n+1), buf)
			archiveOK(e)
			require(copied == n, 400, "Incorrect archive entry size")
			check(file.Sync())
			check(file.Close())
		}
	}
	_, e := f.Seek(0, 0)
	check(e)
	if strings.HasSuffix(name, ".zip") {
		bounded := &directoryReader{f, 8 << 20}
		z, e := zip.NewReader(bounded, size)
		archiveOK(e)
		archiveLimit(len(z.File) <= maxMembers)
		bounded.remaining = -1
		for _, entry := range z.File {
			m := entry.Mode()
			require((m.IsRegular() || m.IsDir()) && entry.Flags&1 == 0 && (entry.Method == zip.Store || entry.Method == zip.Deflate), 400, "Links, encrypted or special archive entries are unsupported")
			add(entry.Name, m.IsDir(), int64(entry.UncompressedSize64), func() io.ReadCloser { src, e := entry.Open(); archiveOK(e); return src })
		}
	} else {
		var raw io.Reader = archiveReader{ctx, f}
		switch {
		case strings.HasSuffix(name, ".tar.gz"), strings.HasSuffix(name, ".tgz"):
			z, e := gzip.NewReader(raw)
			archiveOK(e)
			defer z.Close()
			raw = z
		case strings.HasSuffix(name, ".tar.xz"), strings.HasSuffix(name, ".txz"):
			z, e := (xz.ReaderConfig{DictCap: 32 << 20}).NewReader(raw)
			archiveOK(e)
			raw = z
		case strings.HasSuffix(name, ".tar"):
		default:
			fail(415, "Choose ZIP, TAR, TAR.GZ or TAR.XZ")
		}
		stream := &io.LimitedReader{R: archiveReader{ctx, raw}, N: limit + (16 << 20)}
		t := tar.NewReader(stream)
		for {
			h, e := t.Next()
			archiveLimit(stream.N > 0)
			if e == io.EOF {
				break
			}
			archiveOK(e)
			require(h.Typeflag == tar.TypeReg || h.Typeflag == tar.TypeDir, 400, "Links and special archive entries are unsupported")
			for k := range h.PAXRecords {
				require(!strings.HasPrefix(k, "GNU.sparse."), 400, "Sparse archive entry")
			}
			p := strings.TrimPrefix(h.Name, "./")
			if (p == "" || p == ".") && h.Typeflag == tar.TypeDir {
				continue
			}
			add(p, h.Typeflag == tar.TypeDir, h.Size, func() io.ReadCloser { return io.NopCloser(t) })
		}
		// Verify compression checksums and allow only zero padding after the TAR.
		for {
			n, e := stream.Read(buf)
			archiveLimit(stream.N > 0)
			for _, b := range buf[:n] {
				require(b == 0, 400, "Unexpected trailing archive data")
			}
			if e == io.EOF {
				break
			}
			archiveOK(e)
		}
	}
	return entries
}

func (s *Server) inspectArchive(w http.ResponseWriter, r *http.Request, u user) {
	var in *extraction
	if r.Method == http.MethodPost {
		in = &extraction{}
		decode(r, in)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	respond(w, s.unpack(ctx, u, r.PathValue("id"), in, func() user { return s.current(r) }))
}
func (s *Server) unpack(ctx context.Context, u user, id string, in *extraction, currentUser func() user) object {
	defer s.reserveCompressor("Archive processing is busy. Retry shortly.")()
	v, p, st := s.linkedItem(u, id, List|Read)
	require(st.Mode().IsRegular(), 400, "Select an archive")
	file, e := v.Root.Open(p)
	check(e)
	defer file.Close()
	same := func() {
		current := checked(file.Stat())
		require(linkIdentity(current) == linkIdentity(st) && linkIdentity(v.inspect(p, false)) == linkIdentity(st), 409, "Archive changed. Reopen it.")
	}
	same()
	version := digest(p + "\x00" + linkIdentity(st))
	if in != nil {
		require(in.Version == version, 409, "Archive changed. Reopen it.")
		require(safeName(in.Name) && len(in.Entries) > 0 && len(in.Entries) <= maxMembers, 400, "Select items and a valid new folder name")
	}
	list := scanArchive(ctx, file, p, st.Size(), nil, nil)
	same()
	if in == nil {
		return object{"version": version, "entries": list, "writable": v.permits(parent(p), List|Write), "shared": s.linkLocations(v.ID).contains(parent(p))}
	}
	dst := path.Join(parent(p), in.Name)
	wanted := map[string]member{}
	dirs := map[string]bool{}
	var total, count int64
	for _, i := range in.Entries {
		require(i >= 0 && i < len(list), 400, "Invalid selection")
		m := list[i]
		if _, ok := wanted[m.Path]; ok {
			continue
		}
		wanted[m.Path] = m
		if !m.Dir {
			total += m.Size
			count++
		} else {
			dirs[m.Path] = true
		}
		for d := parent(m.Path); d != ""; d = parent(d) {
			dirs[d] = true
		}
	}
	j := job{ID: token(), Policy: "extract"}
	// Reserve storage, release the mutation lock for decompression, then
	// revalidate session, folder rules and limits inside the publication lock.
	admit := func(except string) volume {
		check(ctx.Err())
		actor := currentUser()
		require(actor.ID == u.ID, 401, "Session ended")
		actor.home = u.home
		to, src, info := s.linkedItem(actor, id, List|Read)
		require(src == p && to.ID == v.ID && linkIdentity(info) == linkIdentity(st), 409, "Archive changed. Reopen it.")
		to = s.access(actor, v.ID, List|Write)
		to.inspect(parent(p), false)
		require(to.inspect(dst, true) == nil, 409, "Choose a new folder name")
		require(in.Shared || !s.linkLocations(to.ID).contains(parent(p)), 409, "This folder is now shared. Reopen the archive to review access.")
		for _, m := range wanted {
			target := dst + "/" + m.Path
			valid(target)
			require(to.permits(target, List|Write), 403, "Restricted destination")
			require(m.Dir || m.Size >= to.rules.MinSize && (to.rules.MaxSize == 0 || m.Size <= to.rules.MaxSize), 413, "File outside destination size limits")
		}
		for d := range dirs {
			require(to.permits(dst+"/"+d, List|Write), 403, "Restricted destination")
		}
		s.admitTree(ctx, actor, to, treeSize{bytes: total, files: count}, except, -1)
		return to
	}
	func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		admit("")
		s.guardPaths(ctx, v, dst)
		s.reserveTree(j.ID, u, v, dst, total, count)
	}()
	task, _ := ctx.Value(progressKey{}).(*work)
	if task != nil {
		task.stats.Size, task.stats.Work = total, total
		task.phase("extracting")
	}
	mkdirErr := v.Root.Mkdir(j.part(), 0700)
	defer s.cleanupTransient(v.Root, j, mkdirErr == nil)
	check(mkdirErr)
	stage, e := v.Root.OpenRoot(j.part())
	check(e)
	defer stage.Close()
	for dir := range dirs {
		check(stage.MkdirAll(dir, 0750))
	}
	result := scanArchive(ctx, file, p, st.Size(), wanted, stage)
	require(slices.Equal(list, result), 409, "Archive changed. Reopen it.")
	same()
	s.mu.Lock()
	defer s.mu.Unlock()
	if task != nil {
		task.phase("finalizing")
	}
	to := admit(j.ID)
	s.guardPaths(ctx, to, dst)
	defer s.invalidateUsage(to.ID)
	task.beginPublish(ctx)
	s.tx(func(t *sql.Tx) {
		deleteFileTree(t, to.ID, dst)
		if !to.Personal {
			for _, m := range wanted {
				if !m.Dir {
					attribute(t, to.ID, dst+"/"+m.Path, u.ID, m.Size)
				}
			}
		}
		check(ctx.Err())
		renameNew(to, j.part(), dst)
		if task != nil {
			run(t, "UPDATE background_jobs SET state='done',done=total,bytes=?,updated=?,spec=json_set(spec,'$.Result.target',?) WHERE id=?", task.bytes, now(), dst, task.id)
		}
	})
	s.refreshIndex(to.ID)
	s.emitEvent(to, u.ID, "extract", p, dst)
	return object{"path": dst, "files": count, "bytes": total}
}
