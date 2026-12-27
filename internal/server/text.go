package server

import (
	"bytes"
	"database/sql"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

const textLimit = 1 << 20
const tailLimit = 64 << 10

func (s *Server) textRoutes() {
	s.storageRoute("GET /api/v1/files/{id}/text", s.readText)
	s.storageRoute("PUT /api/v1/files/{id}/text", s.saveText)
	s.storageRoute("GET /api/v1/description", s.description)
}

func textName(p string) bool {
	n := strings.ToLower(path.Base(p))
	switch n {
	case "makefile", "dockerfile", "readme", "license", "changelog":
		return true
	}
	switch path.Ext(n) {
	case ".txt", ".md", ".markdown", ".log", ".ts", ".js", ".jsx", ".tsx", ".yaml", ".yml", ".go", ".py", ".rs", ".rb", ".csv", ".json", ".jsonl", ".sql", ".sh", ".css", ".html", ".xml", ".toml", ".ini", ".conf", ".env", ".java", ".php", ".swift", ".c", ".cpp", ".cc", ".h", ".hpp", ".mjs", ".cjs", ".bash", ".zsh", ".diff", ".patch", ".gitignore", ".properties", ".lua", ".kt", ".cs", ".scss", ".vue", ".svelte", ".mod", ".sum":
		return true
	}
	return false
}

func validText(b []byte) bool { return utf8.Valid(b) && bytes.IndexByte(b, 0) == -1 }

// Bound both normal preview and live tail reads. Discard only incomplete
// UTF-8 at the cut boundary. Invalid bytes elsewhere must never be replaced.
func textWindow(v volume, p string, st fs.FileInfo, limit int64, tail bool) []byte {
	f, e := v.Root.Open(p)
	check(e)
	defer f.Close()
	info, e := f.Stat()
	check(e)
	require(os.SameFile(st, info) && info.Mode().IsRegular(), 409, "File changed. Reload to continue.")
	offset := int64(0)
	if tail {
		offset = max(0, info.Size()-limit)
	}
	b := make([]byte, min(info.Size(), limit))
	n, e := f.ReadAt(b, offset)
	if e != io.EOF {
		check(e)
	}
	b = b[:n]
	if offset > 0 {
		for len(b) > 0 && !utf8.RuneStart(b[0]) {
			b = b[1:]
		}
	}
	if !tail {
		after, e := f.Stat()
		check(e)
		require(linkIdentity(after) == linkIdentity(st) && int64(n) == min(info.Size(), limit), 409, "File changed. Reload to continue.")
	}
	if tail || info.Size() > limit {
		for i := len(b) - 1; i >= 0 && i >= len(b)-utf8.UTFMax; i-- {
			if utf8.RuneStart(b[i]) {
				if !utf8.FullRune(b[i:]) {
					b = b[:i]
				}
				break
			}
		}
	}
	return b
}

// The token includes the file's content. Restoring the old size and mtime
// after a concurrent write must not let an old browser tab overwrite it.
func textVersion(v volume, p string, st fs.FileInfo, data []byte) string {
	return digest(v.ID + "\x00" + p + "\x00" + linkIdentity(st) + "\x00" + digest(string(data)))
}

func (s *Server) readText(w http.ResponseWriter, r *http.Request, u user) {
	v, p, st := s.linkedItem(u, r.PathValue("id"), List|Read)
	require(!st.IsDir() && textName(p), 415, "Choose a text file")
	tail := r.URL.Query().Get("tail") == "1"
	limit := int64(textLimit)
	if tail {
		limit = tailLimit
	} else if r.URL.Query().Get("preview") == "1" {
		limit = 256 << 10
	}
	data := textWindow(v, p, st, limit, tail)
	require(validText(data), 415, "This file is not UTF-8 text.")
	version := textVersion(v, p, st, data)
	if tail && r.URL.Query().Get("after") == version {
		respond(w, object{"unchanged": true})
		return
	}
	truncated := st.Size() > limit
	var warning string
	if !tail && !truncated && v.permits(p, Write|Delete) {
		links := s.linkLocations(v.ID)
		if links.linked[p] {
			warning = "Saving replaces this file and may invalidate public links."
		}
		if links.contains(parent(p)) {
			warning += " Guests with a folder link may see your changes."
		}
	}
	respond(w, object{"warning": strings.TrimSpace(warning), "text": string(data), "revision": version, "truncated": truncated, "size": st.Size(),
		"editable": !tail && !truncated && v.permits(p, Write|Delete)})
}

// Fixed immediate children only. Never interpret arbitrary user HTML as a
// folder page or fetch files referenced by it.
func (s *Server) description(w http.ResponseWriter, r *http.Request, u user) {
	v := s.access(u, r.URL.Query().Get("volume"), List|Read)
	p := r.URL.Query().Get("path")
	require(v.inspect(p, false).IsDir(), 400, "Choose a folder")
	for _, name := range []string{"README.md", "readme.md", "Readme.md", "README.markdown", "README.txt", "readme.txt", "Readme.txt", "README", "description.md", "description.txt"} {
		file := path.Join(p, name)
		if !v.permits(file, List|Read) {
			continue
		}
		st, e := sharedFile(v.Root, file)
		if e != nil || st == nil || st.Size() == 0 {
			continue
		}
		b := textWindow(v, file, st, tailLimit, false)
		if !validText(b) {
			continue
		}
		// The description can be outside the loaded page or current folder filters.
		it := liveItem(file, st)
		it.Rights = v.rightsAt(file)
		s.tx(func(t *sql.Tx) { it.ID = fileID(t, v.ID, file) })
		respond(w, object{"name": name, "item": it, "text": string(b), "truncated": st.Size() > tailLimit})
		return
	}
	respond(w, object{})
}

func (s *Server) saveText(w http.ResponseWriter, r *http.Request, u user) {
	const rights = List | Read | Write | Delete
	id := r.PathValue("id")
	v, p, st := s.linkedItem(u, id, rights)
	require(!st.IsDir() && textName(p), 415, "Choose a text file")
	require(st.Size() <= textLimit && r.ContentLength <= textLimit, 413, "Editing is limited to 1 MiB.")
	expected := r.Header.Get("If-Match")
	require(expected != "", 428, "Reopen the file before saving.")
	data, e := io.ReadAll(io.LimitReader(r.Body, textLimit+1))
	check(e)
	require(len(data) <= textLimit, 413, "Editing is limited to 1 MiB.")
	require(validText(data), 415, "Save a UTF-8 text file.")
	j := job{ID: token(), UID: u.ID, Volume: v.ID, Path: p, Policy: "replace", Size: int64(len(data)), Chunk: indexChunk(int64(len(data)))}
	lock := s.lockFor(j.ID)
	lock.Lock()
	defer lock.Unlock()
	// Stage, verify and publish through the normal upload journal. Other
	// clients can never observe a partially written file.
	revalidate := func() user {
		current := s.current(r)
		require(current.ID == u.ID, 401, "Session expired")
		current.home = u.home
		v, p, st = s.linkedItem(current, id, rights)
		require(v.ID == j.Volume && p == j.Path && !st.IsDir() && st.Size() <= textLimit, 412, "File changed. Reload before saving.")
		check(r.Context().Err())
		original := textWindow(v, p, st, textLimit, false)
		require(validText(original), 415, "This file is not UTF-8 text.")
		require(expected == `"`+textVersion(v, p, st, original)+`"`, 412, "File changed. Copy your edits before reloading.")
		return current
	}
	hashes := ""
	if len(data) > 0 {
		hashes = digest(string(data))
	}
	key := manifestKey(j.Size, j.Chunk, hashes)
	j.Mtime = time.Now().UnixMilli()
	// The non-resumable 'guest' state is also used by mounted writes.
	// Reserve before creating the file so even a crash during Sync leaves
	// enough information for restart cleanup. Keep the replace policy.
	func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		current := revalidate()
		s.admitUpload(r.Context(), current, v, j.Size, "")
		s.tx(func(t *sql.Tx) {
			insertManifest(t, j.ID, u.ID, v.ID, manifest{Path: p, Size: j.Size, Chunk: j.Chunk, Mtime: j.Mtime, Policy: j.Policy}, hashes, key)
			run(t, "UPDATE uploads SET state='guest' WHERE id=?", j.ID)
		})
	}()
	defer s.db.Exec("DELETE FROM uploads WHERE id=? AND state IN ('guest','active')", j.ID)
	f, e := v.Root.OpenFile(j.part(), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	check(e)
	defer f.Close()
	defer v.Root.Remove(j.part())
	_, e = f.Write(data)
	check(e)
	check(f.Sync())
	require(len(j.verify(r.Context(), f, hashes)) == 0, 422, "Staged text did not verify.")
	info, e := f.Stat()
	check(e)
	s.mu.Lock()
	defer s.mu.Unlock()
	current := revalidate()
	stage, e := v.Root.Lstat(j.part())
	check(e)
	require(os.SameFile(stage, info) && stamp(stage) == stamp(info) && info.Size() == j.Size && stage.Sys().(*syscall.Stat_t).Nlink == 1, 409, "Staging file changed")
	j.edit = true
	s.publishVerified(r.Context(), current, v, j, f, info)
	saved, e := f.Stat()
	check(e)
	respond(w, object{"revision": textVersion(v, p, saved, data), "size": saved.Size(), "modified": saved.ModTime().UnixMilli()})
}
