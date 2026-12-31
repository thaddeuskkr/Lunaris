package server

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"strings"

	"github.com/ulikunitz/xz"
)

func archiveType(format string) string {
	switch format {
	case "", "zip":
		return "application/zip"
	case "tar":
		return "application/x-tar"
	case "tar.gz":
		return "application/gzip"
	case "tar.xz":
		return "application/x-xz"
	default:
		fail(400, "Choose ZIP, TAR, TAR.GZ or TAR.XZ")
	}
	return ""
}

func (s *Server) archiveFilename(format string) string {
	filename := s.settings.Load().Appearance.archiveName()
	if format != "" {
		filename = strings.TrimSuffix(filename, ".zip") + "." + format
	}
	return filename
}

// Interactive requests fail fast. Prepared archives wait for a slot.
func (s *Server) reserveCompressor(message string) func() {
	select {
	case s.compressors <- struct{}{}:
		return func() { <-s.compressors }
	default:
		fail(503, message)
		return nil
	}
}

func (s *Server) archive(w http.ResponseWriter, r *http.Request, u user, op operation) {
	v := s.access(u, op.Volume, Read|List)
	archiveType(op.Format)
	for _, p := range op.Paths {
		v.inspect(p, false)
	}
	if op.Format == "tar.gz" || op.Format == "tar.xz" {
		defer s.reserveCompressor("Archive compression is busy. Retry shortly.")()
	}
	filename := s.archiveFilename(op.Format)
	writeBundle(w, r, v, op.Paths, filename, "", op.Format)
	if r.Method != "HEAD" {
		s.auditFile(v, u.ID, "Download archive", "", "")
	}
}

// Public folder links retain their existing ZIP-only download.
func streamArchive(w http.ResponseWriter, r *http.Request, v volume, paths []string, filename, prefix string) {
	writeBundle(w, r, v, paths, filename, prefix, "zip")
}

type archiveOutput struct {
	io.Writer
	started bool
}

func (out *archiveOutput) Write(p []byte) (int, error) {
	out.started = true
	return out.Writer.Write(p)
}

func writeBundle(w http.ResponseWriter, r *http.Request, v volume, paths []string, filename, prefix, format string) {
	w.Header().Set("Content-Type", archiveType(format))
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
	if r.Method == "HEAD" {
		return
	}
	out := &archiveOutput{Writer: w}
	defer func() {
		if e := recover(); e != nil {
			// Once the first bytes have gone out, abort the transport. A
			// JSON error appended to an archive looks like a successful save.
			if out.started {
				panic(http.ErrAbortHandler)
			}
			w.Header().Del("Content-Disposition")
			panic(e)
		}
	}()
	encodeBundle(r.Context(), out, v, paths, prefix, format, nil)
}
func encodeBundle(ctx context.Context, out io.Writer, v volume, paths []string, prefix, format string, record func(string, fs.FileInfo)) {
	var zipOut *zip.Writer
	var tarOut *tar.Writer
	var compressor io.WriteCloser
	switch format {
	case "", "zip":
		zipOut = zip.NewWriter(out)
	case "tar":
		tarOut = tar.NewWriter(out)
	case "tar.gz":
		compressor = gzip.NewWriter(out)
		tarOut = tar.NewWriter(compressor)
	case "tar.xz":
		x, e := (xz.WriterConfig{DictCap: 1 << 20}).NewWriter(out)
		check(e)
		compressor = x
		tarOut = tar.NewWriter(compressor)
	}
	buf := make([]byte, 256<<10)
	count, nameBytes := 0, 0
	add := func(p string, st fs.FileInfo) {
		check(ctx.Err())
		if record != nil {
			record(p, st)
		}
		name := path.Join(prefix, p)
		require(fs.ValidPath(name) && name != "." && (len(name) < 2 || name[1] != ':'), 400, "Unsupported archive path")
		if st.IsDir() {
			name += "/"
		}
		count++
		nameBytes += len(name)
		require(count <= 100000 && nameBytes <= 32<<20, 413, "Select fewer files to archive")
		var dst io.Writer
		if zipOut != nil {
			h, e := zip.FileInfoHeader(st)
			check(e)
			h.Name = name
			dst, e = zipOut.CreateHeader(h)
			check(e)
		} else {
			h := &tar.Header{Name: name, Mode: 0644, Size: st.Size(), Typeflag: tar.TypeReg, ModTime: st.ModTime(), Format: tar.FormatPAX}
			if st.IsDir() {
				h.Typeflag = tar.TypeDir
				h.Mode = 0755
				h.Size = 0
			}
			check(tarOut.WriteHeader(h))
			dst = tarOut
		}
		if st.IsDir() {
			return
		}
		f, e := v.Root.Open(p)
		check(e)
		defer f.Close()
		current, e := f.Stat()
		check(e)
		require(current.Mode().IsRegular() && os.SameFile(st, current) && stamp(current) == stamp(st), 409, "File changed during download")
		for left := st.Size(); left > 0; {
			check(ctx.Err())
			n, e := io.ReadFull(f, buf[:min(left, int64(len(buf)))])
			check(e)
			_, e = dst.Write(buf[:n])
			if j, _ := ctx.Value(progressKey{}).(*work); j != nil && record != nil {
				j.add(n)
			}
			check(e)
			left -= int64(n)
		}
		current, e = f.Stat()
		check(e)
		require(stamp(current) == stamp(st), 409, "File changed during download")
	}
	for _, p := range bundleRoots(paths) {
		st := v.inspect(p, false)
		add(p, st)
		if st.IsDir() {
			v.walk(ctx, p, true, add)
		}
	}
	if zipOut != nil {
		check(zipOut.Close())
	}
	if tarOut != nil {
		check(tarOut.Close())
	}
	if compressor != nil {
		check(compressor.Close())
	}
}

// Export each path once even if a search selected both a folder and
// its children. Keep the request order for unrelated items.
func bundleRoots(paths []string) []string {
	var result []string
	roots := stringSet(paths)
	for _, p := range paths {
		if !roots[p] {
			continue
		}
		roots[p] = false
		if selectedParent(roots, p) {
			continue
		}
		result = append(result, p)
	}
	return result
}
