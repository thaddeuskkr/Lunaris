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
	"time"
	"unicode/utf8"
)

const textLimit = 1 << 20
const descriptionLimit = 64 << 10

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

// Discard only incomplete UTF-8 at the preview limit. Invalid bytes
// elsewhere must never be replaced.
func textWindow(v volume, p string, st fs.FileInfo, limit int64) []byte {
	f, e := v.Root.Open(p)
	check(e)
	defer f.Close()
	info, e := f.Stat()
	check(e)
	require(os.SameFile(st, info) && info.Mode().IsRegular(), 409, "File changed. Reload to continue.")
	b := make([]byte, min(info.Size(), limit))
	n, e := f.ReadAt(b, 0)
	if e != io.EOF {
		check(e)
	}
	after, e := f.Stat()
	check(e)
	require(linkIdentity(after) == linkIdentity(st) && n == len(b), 409, "File changed. Reload to continue.")
	if info.Size() > limit {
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

// Detection is opt-in for unknown names and never expands the editor's allowlist.
func readDocument(r *http.Request, v volume, p string, st fs.FileInfo) ([]byte, bool, bool) {
	known := textName(p)
	require(st.Mode().IsRegular() && (known || r.URL.Query().Get("detect") == "1"), 415, "Choose a text file")
	limit := int64(textLimit)
	if r.URL.Query().Get("preview") == "1" {
		limit = 256 << 10
	}
	data := textWindow(v, p, st, limit)
	require(validText(data), 415, "This file is not UTF-8 text.")
	if !known {
		require(len(data) > 0 && bytes.IndexFunc(data, func(c rune) bool {
			return c < 0x20 && c != '\n' && c != '\r' && c != '\t' && c != '\f' || c >= 0x7f && c <= 0x9f
		}) < 0, 415, "Preview unavailable for this file type")
	}
	return data, st.Size() > limit, known
}

func (s *Server) readText(w http.ResponseWriter, r *http.Request, u user) {
	v, p, st := s.linkedItem(u, r.PathValue("id"), List|Read)
	data, truncated, known := readDocument(r, v, p, st)
	version := textVersion(v, p, st, data)
	expires := s.davLockExpiry(v, p)
	editable := known && expires == 0 && !truncated && v.permits(p, Write|Delete)
	var warning string
	if editable {
		links := s.linkLocations(v.ID)
		if links.linked[p] {
			warning = "Saving replaces this file and may revoke direct access or invalidate public links."
		}
		if insideFolder(links.public, parent(p)) {
			warning += " Guests with a folder link may see your changes."
		} else if links.contains(parent(p)) {
			warning += " People with access to this shared folder may see your changes."
		}
	}
	respond(w, object{"warning": strings.TrimSpace(warning), "text": string(data), "revision": version, "truncated": truncated, "size": st.Size(),
		"editable": editable, "webdavLocked": expires != 0, "webdavLockExpires": expires})
}

// Fixed immediate children only. Never interpret arbitrary user HTML as a
// folder page or fetch files referenced by it.
func (s *Server) description(w http.ResponseWriter, r *http.Request, u user) {
	v := s.access(u, r.URL.Query().Get("volume"), List|Read)
	folderDescription(w, v, r.URL.Query().Get("path"), func(it *item) {
		it.Rights = v.rightsAt(it.Path)
		s.tx(func(t *sql.Tx) { it.ID = fileID(t, v.ID, it.Path) })
	})
}

func folderDescription(w http.ResponseWriter, v volume, p string, prepare func(*item)) {
	require(v.inspect(p, false).IsDir(), 400, "Choose a folder")
	for _, name := range []string{"README.md", "readme.md", "Readme.md", "README.markdown", "README.txt", "readme.txt", "Readme.txt", "README", "description.md", "description.txt"} {
		file := path.Join(p, name)
		if !v.permits(file, v.required|List|Read) {
			continue
		}
		st, e := sharedFile(v.Root, file)
		if e != nil || st == nil || st.Size() == 0 {
			continue
		}
		b := textWindow(v, file, st, descriptionLimit)
		if !validText(b) {
			continue
		}
		// The description can be outside the loaded page or current folder filters.
		it := liveItem(file, st)
		prepare(&it)
		respond(w, object{"name": name, "item": it, "text": string(b), "truncated": st.Size() > descriptionLimit})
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
	j := job{ID: token(), UID: u.ID, Volume: v.ID, Path: p, Policy: "replace", State: "guest", Size: int64(len(data)), Chunk: indexChunk(int64(len(data)))}
	lock := s.lockFor(j.ID)
	lock.Lock()
	defer lock.Unlock()
	// Stage, verify and publish through the normal upload journal. Other
	// clients can never observe a partially written file.
	revalidate := func() user {
		current := s.revalidate(r, u)
		v, p, st = s.linkedItem(current, id, rights)
		require(v.ID == j.Volume && p == j.Path && !st.IsDir() && st.Size() <= textLimit, 412, "File changed. Reload before saving.")
		s.guardDAV(v, p, false)
		check(r.Context().Err())
		original := textWindow(v, p, st, textLimit)
		require(validText(original), 415, "This file is not UTF-8 text.")
		require(expected == `"`+textVersion(v, p, st, original)+`"`, 412, "File changed. Copy your edits before reloading.")
		return current
	}
	hashes := ""
	if len(data) > 0 {
		hashes = digest(string(data))
	}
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
			insertTransient(t, j, hashes)
		})
	}()
	f, e := v.Root.OpenFile(j.part(), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	defer s.cleanupTransient(v.Root, j, e == nil)
	check(e)
	defer f.Close()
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
	require(os.SameFile(stage, info) && stamp(stage) == stamp(info) && info.Size() == j.Size && linkCount(stage) == 1, 409, "Staging file changed")
	j.edit = true
	s.publishVerified(r.Context(), current, v, j, f, info, "")
	saved, e := f.Stat()
	check(e)
	respond(w, object{"revision": textVersion(v, p, saved, data), "size": saved.Size(), "modified": saved.ModTime().UnixMilli()})
}
