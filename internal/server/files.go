package server

import (
	"archive/zip"
	"cmp"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

const stage = ".lunaris"

func safeName(n string) bool {
	return n != "" && n != "." && n != ".." && len(n) <= 255 && utf8.ValidString(n) && !strings.ContainsAny(n, "/\\\x00\r\n") && !strings.HasPrefix(strings.ToLower(n), stage)
}
func valid(p string) {
	require(len(p) <= 4096, 400, "Path too long")
	if p == "" {
		return
	}
	for _, part := range strings.Split(p, "/") {
		require(safeName(part), 400, "Invalid path")
	}
}
func parent(p string) string {
	d := path.Dir(p)
	if d == "." {
		return ""
	}
	return d
}
func dot(p string) string {
	if p == "" {
		return "."
	}
	return p
}

// Reject aliases as well as escapes. os.Root independently confines every syscall.
func (v volume) inspect(p string, missing bool) fs.FileInfo {
	valid(p)
	cur := ""
	var st fs.FileInfo
	for _, n := range strings.Split(dot(p), "/") {
		cur = path.Join(cur, n)
		info, e := v.Root.Lstat(cur)
		if missing && errors.Is(e, fs.ErrNotExist) {
			return nil
		}
		check(e)
		require(info.IsDir() || info.Mode().IsRegular(), 403, "Links and special files are unavailable")
		st = info
	}
	return st
}
func (v volume) walk(ctx context.Context, p string, recursive bool, fn func(string, fs.FileInfo)) {
	f, e := v.Root.Open(dot(p))
	check(e)
	defer f.Close()
	for {
		check(ctx.Err())
		entries, err := f.ReadDir(256)
		for _, de := range entries {
			if !safeName(de.Name()) || de.Type()&fs.ModeSymlink != 0 {
				continue
			}
			name := path.Join(p, de.Name())
			st, e := v.Root.Lstat(name)
			if errors.Is(e, fs.ErrNotExist) {
				continue
			}
			check(e)
			if !st.IsDir() && !st.Mode().IsRegular() {
				continue
			}
			fn(name, st)
			if recursive && st.IsDir() {
				v.walk(ctx, name, true, fn)
			}
		}
		if err == io.EOF {
			break
		}
		check(err)
	}
}
func (v volume) size(ctx context.Context, p string) int64 {
	st := v.inspect(p, false)
	if !st.IsDir() {
		return st.Size()
	}
	var n int64
	v.walk(ctx, p, true, func(_ string, st fs.FileInfo) {
		if !st.IsDir() {
			n += st.Size()
		}
	})
	return n
}

// Check only direct children of folders on the sidebar page. A folder that
// disappears or cannot be opened should not prevent listing its siblings.
func (v volume) hasSubfolders(ctx context.Context, p string) bool {
	f, err := v.Root.Open(p)
	if err != nil {
		return false
	}
	defer f.Close()
	for {
		check(ctx.Err())
		entries, err := f.ReadDir(128)
		for _, entry := range entries {
			if entry.IsDir() && safeName(entry.Name()) {
				return true
			}
		}
		if err != nil {
			return false
		}
	}
}

type item struct {
	ID, Path, Name string
	Dir            bool
	Size, Modified int64
	HasSubfolders  bool `json:",omitempty"`
}

func (s *Server) list(w http.ResponseWriter, r *http.Request, u user) {
	q := r.URL.Query()
	v := s.access(u, q.Get("volume"), List)
	p := q.Get("path")
	dirs := q.Get("dirs") == "1"
	page, total, cursor := v.listPage(r, p, strings.ToLower(q.Get("q")), dirs)
	var folderID string
	s.tx(func(t *sql.Tx) {
		if p != "" && !dirs {
			folderID = fileID(t, v.ID, p)
		}
		for i, it := range page {
			page[i].ID = fileID(t, v.ID, it.Path)
		}
	})
	respond(w, object{"items": page, "cursor": cursor, "total": total, "folderID": folderID})
}

// Public listings reuse bounded sorting and cursors without allocating volume file IDs.
func (v volume) listPage(r *http.Request, p, search string, dirs bool) ([]item, int, string) {
	require(v.inspect(p, false).IsDir(), 400, "Select a folder")
	q := r.URL.Query()

	order, desc := q.Get("sort"), q.Get("desc") == "1"
	compare := func(a, b item) int {
		if a.Dir != b.Dir {
			if a.Dir {
				return -1
			}
			return 1
		}
		var c int
		switch order {
		case "modified":
			c = cmp.Compare(a.Modified, b.Modified)
		case "size":
			c = cmp.Compare(a.Size, b.Size)
		case "type":
			c = cmp.Compare(path.Ext(a.Name), path.Ext(b.Name))
		}
		if c == 0 {
			c = cmp.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
		}
		if c == 0 {
			c = cmp.Compare(a.Path, b.Path)
		}
		if desc {
			return -c
		}
		return c
	}
	var after item
	if raw := q.Get("cursor"); raw != "" {
		bs, e := base64.RawURLEncoding.DecodeString(raw)
		require(e == nil && json.Unmarshal(bs, &after) == nil, 400, "Invalid cursor")
	}
	const limit = 200
	page := make([]item, 0, 2*limit)
	count, total := 0, 0
	v.walk(r.Context(), p, search != "", func(name string, st fs.FileInfo) {
		if dirs && !st.IsDir() || search != "" && !strings.Contains(strings.ToLower(st.Name()), search) {
			return
		}
		total++
		it := item{Path: name, Name: st.Name(), Dir: st.IsDir(), Size: st.Size(), Modified: st.ModTime().UnixMilli()}
		if after.Path != "" && compare(it, after) <= 0 {
			return
		}
		count++
		if len(page) >= limit && compare(page[limit-1], it) <= 0 {
			return
		}
		page = append(page, it)
		if len(page) == limit || len(page) == 2*limit {
			slices.SortFunc(page, compare)
			page = page[:limit]
		}
	})
	slices.SortFunc(page, compare)
	page = page[:min(limit, len(page))]
	cursor := ""
	if count > limit {
		b, _ := json.Marshal(page[limit-1])
		cursor = base64.RawURLEncoding.EncodeToString(b)
	}
	if dirs {
		for i := range page {
			page[i].HasSubfolders = v.hasSubfolders(r.Context(), page[i].Path)
		}
	}
	return page, total, cursor
}

func fileID(t *sql.Tx, vid, p string) string {
	id := token()
	res := run(t, "INSERT OR IGNORE INTO files VALUES(?,?,?)", id, vid, p)
	if n, _ := res.RowsAffected(); n == 0 {
		check(t.QueryRow("SELECT id FROM files WHERE vid=? AND path=?", vid, p).Scan(&id))
	}
	return id
}

func (s *Server) fileRoutes() {
	s.storageRoute("GET /api/v1/usage", s.usage)
	s.storageRoute("GET /api/v1/files", s.list)
	s.storageRoute("GET /api/v1/files/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		var vid, p string
		check(s.db.QueryRow("SELECT vid,path FROM files WHERE id=?", r.PathValue("id")).Scan(&vid, &p))
		v := s.access(u, vid, Read)
		st := v.inspect(p, false)
		require(!st.IsDir(), 400, "Use archive for folders")
		f, e := v.Root.Open(p)
		check(e)
		defer f.Close()
		serve(w, r, p, st, f, r.URL.Query().Has("preview"))
	})
	s.storageRoute("GET /api/v1/size", func(w http.ResponseWriter, r *http.Request, u user) {
		q := r.URL.Query()
		v := s.access(u, q.Get("volume"), List)
		respond(w, v.size(r.Context(), q.Get("path")))
	})
	s.storageRoute("POST /api/v1/files", s.mutate)
	s.storageRoute("POST /api/v1/archives", func(w http.ResponseWriter, r *http.Request, u user) {
		op := readOp(r)
		s.access(u, op.Volume, Read|List)
		b, e := json.Marshal(op)
		check(e)
		id := token()
		run(s.db, "INSERT INTO archives VALUES(?,?,?,?)", id, u.ID, string(b), now()+120)
		respond(w, object{"id": id})
	})
	s.storageRoute("GET /api/v1/archives/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		var raw string
		check(s.db.QueryRow("SELECT spec FROM archives WHERE id=? AND uid=? AND expires>?", r.PathValue("id"), u.ID, now()).Scan(&raw))
		var op operation
		check(json.Unmarshal([]byte(raw), &op))
		s.archive(w, r, u, op)
	})
	s.storageRoute("POST /api/v1/archive", func(w http.ResponseWriter, r *http.Request, u user) { s.archive(w, r, u, readOp(r)) })
}

var previewTypes = map[string]string{
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".png":  "image/png",
	".gif":  "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".mp4":  "video/mp4",
	".mov":  "video/quicktime",
	".webm": "video/webm",
	".ogg":  "audio/ogg",
	".mp3":  "audio/mpeg",
	".wav":  "audio/wav",
	".flac": "audio/flac",
	".m4a":  "audio/mp4",
	".m4v":  "video/mp4",
	".opus": "audio/ogg",
}

func serve(w http.ResponseWriter, r *http.Request, p string, st fs.FileInfo, f io.ReadSeeker, preview bool) {
	kind := "attachment"
	typ := "application/octet-stream"
	if preview {
		ext := strings.ToLower(path.Ext(p))
		typ = previewTypes[ext]
		if typ == "" {
			typ = "text/plain; charset=utf-8"
		}
		kind = "inline"
	}
	h := w.Header()
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Content-Disposition", mime.FormatMediaType(kind, map[string]string{"filename": path.Base(p)}))
	h.Set("Content-Type", typ)
	h.Set("ETag", `"`+digest(stamp(st))+`"`)
	http.ServeContent(w, r, path.Base(p), st.ModTime(), f)
}

type operation struct {
	Volume, Op, To, Name string
	Paths                []string
}

func readOp(r *http.Request) operation {
	var op operation
	decode(r, &op)
	valid(op.To)
	require(len(op.Paths) > 0 && len(op.Paths) <= 5000, 400, "Select 1–5000 items")
	for _, p := range op.Paths {
		valid(p)
		require(p != "", 400, "Select an item")
	}
	return op
}
func (s *Server) mutate(w http.ResponseWriter, r *http.Request, u user) {
	op := readOp(r)
	rights := map[string]int{"mkdir": Write, "create": Write, "copy": Read | Write, "move": Write | Delete, "rename": Write | Delete, "delete": Delete}[op.Op]
	require(rights > 0, 400, "Invalid action")
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.access(u, op.Volume, rights)
	// On failure the preceding paths finished. The failing path may itself be partially changed.
	for i, p := range op.Paths {
		if len(op.Paths) > 1 {
			w.Header().Set("X-Lunaris-Failed-Index", strconv.Itoa(i))
		}
		if op.Op == "mkdir" || op.Op == "create" {
			require(v.inspect(p, true) == nil, 409, "Already exists")
			if op.Op == "mkdir" {
				check(v.Root.MkdirAll(p, 0750))
			} else {
				f, e := v.Root.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0640)
				check(e)
				check(f.Close())
			}
			continue
		}
		src := v.inspect(p, false)
		if op.Op == "delete" {
			check(v.Root.RemoveAll(p))
			run(s.db, "DELETE FROM files WHERE vid=? AND (path=? OR instr(path,?||'/')=1)", v.ID, p, p)
			continue
		}
		dest := path.Join(op.To, path.Base(p))
		if op.Op == "rename" {
			require(safeName(op.Name), 400, "Invalid name")
			dest = path.Join(parent(p), op.Name)
		}
		require(!strings.HasPrefix(strings.ToLower(dest)+"/", strings.ToLower(p)+"/"), 400, "Choose a different folder")
		require(v.inspect(dest, true) == nil, 409, "Destination exists")
		if op.Op == "copy" {
			var extra int64
			if v.Quota > 0 || s.storageLimit(u.ID) > 0 {
				extra = v.size(r.Context(), p)
			}
			s.quota(r.Context(), u, v, extra, "")
			s.copyTree(r.Context(), u, v, p, dest, src)
		} else {
			check(v.Root.Rename(p, dest))
			s.tx(func(t *sql.Tx) {
				run(t, "DELETE FROM files WHERE vid=? AND (path=? OR instr(path,?||'/')=1)", v.ID, dest, dest)
				run(t, "UPDATE files SET path=?||substr(path,length(?)+1) WHERE vid=? AND (path=? OR instr(path,?||'/')=1)", dest, p, v.ID, p, p)
				run(t, "UPDATE uploads SET target=?||substr(target,length(?)+1) WHERE vid=? AND state='done' AND (target=? OR instr(target,?||'/')=1)", dest, p, v.ID, p, p)
			})
		}
	}
	w.Header().Del("X-Lunaris-Failed-Index")
	respond(w, true)
}
func (s *Server) copyTree(ctx context.Context, u user, v volume, src, dst string, st fs.FileInfo) {
	tmp := stage + "-copy-" + token()
	defer v.Root.RemoveAll(tmp)
	copyOne := func(name string, info fs.FileInfo) {
		target := tmp + strings.TrimPrefix(name, src)
		if info.IsDir() {
			check(v.Root.Mkdir(target, 0750))
			return
		}
		f, e := v.Root.Open(name)
		check(e)
		defer f.Close()
		out, e := v.Root.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0640)
		check(e)
		defer out.Close()
		_, e = io.Copy(out, f)
		check(e)
		check(out.Sync())
		check(out.Close())
		check(v.Root.Chtimes(target, info.ModTime(), info.ModTime()))
	}
	copyOne(src, st)
	if st.IsDir() {
		v.walk(ctx, src, true, copyOne)
	}
	if v.Personal {
		check(v.Root.Rename(tmp, dst))
		return
	}
	// Keep the potentially long data copy outside the SQLite write transaction.
	s.tx(func(t *sql.Tx) {
		if st.IsDir() {
			v.walk(ctx, tmp, true, func(name string, info fs.FileInfo) {
				if !info.IsDir() {
					attribute(t, v.ID, dst+strings.TrimPrefix(name, tmp), u.ID, info.Size())
				}
			})
		} else {
			attribute(t, v.ID, dst, u.ID, st.Size())
		}
		check(v.Root.Rename(tmp, dst))
	})
}
func (s *Server) archive(w http.ResponseWriter, r *http.Request, u user, op operation) {
	v := s.access(u, op.Volume, Read|List)
	for _, p := range op.Paths {
		v.inspect(p, false)
	}
	streamArchive(w, r, v, op.Paths, s.settings.Load().Appearance.archiveName(), "")
}

func streamArchive(w http.ResponseWriter, r *http.Request, v volume, paths []string, filename, prefix string) {
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
	z := zip.NewWriter(w)
	add := func(p string, st fs.FileInfo) {
		h, e := zip.FileInfoHeader(st)
		check(e)
		h.Name = path.Join(prefix, p)
		if st.IsDir() {
			h.Name += "/"
		}
		dst, e := z.CreateHeader(h)
		check(e)
		if !st.IsDir() {
			f, e := v.Root.Open(p)
			check(e)
			defer f.Close()
			_, e = io.Copy(dst, f)
			check(e)
		}
	}
	for _, p := range paths {
		st := v.inspect(p, false)
		add(p, st)
		if st.IsDir() {
			v.walk(r.Context(), p, true, add)
		}
	}
	check(z.Close())
}
