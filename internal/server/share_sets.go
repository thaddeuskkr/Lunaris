package server

import (
	"archive/zip"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
)

// shares.fid remains the anchor for older installations. Every member, even
// the anchor, has its own identity. Invalidate the whole link if a file is
// removed or crosses a drive boundary, never silently change its scope.
const shareSetSchema = `
CREATE TABLE IF NOT EXISTS share_items(
 share TEXT NOT NULL REFERENCES shares ON DELETE CASCADE, seq INTEGER NOT NULL,
 fid TEXT NOT NULL REFERENCES files ON DELETE CASCADE, identity TEXT NOT NULL, alias TEXT NOT NULL,
 PRIMARY KEY(share,seq), UNIQUE(share,fid), UNIQUE(share,alias));
CREATE INDEX IF NOT EXISTS share_items_by_file ON share_items(fid);
CREATE TRIGGER IF NOT EXISTS share_item_removed BEFORE DELETE ON files
BEGIN DELETE FROM shares WHERE id IN (SELECT share FROM share_items WHERE fid=OLD.id); END;
CREATE TRIGGER IF NOT EXISTS share_item_moved BEFORE UPDATE OF vid ON files WHEN NEW.vid<>OLD.vid
BEGIN DELETE FROM shares WHERE id IN (SELECT share FROM share_items WHERE fid=OLD.id); END;
`

type shareMember struct {
	id, p, identity, alias string
}

func setIdentity(n int) string {
	return "set:" + strconv.Itoa(n)
}

func checkSetPermissions(rights int) {
	require(rights > 0 && rights & ^(guestRead|guestGet) == 0, 400, "Choose Browse and preview or Download for a selection")
}

// Keep aliases stable on rename. Neither a ZIP nor a guest request should
// ever include the path to a folder outside this selection.
func (s *Server) newSelection(v volume, ids []string) []shareMember {
	used, seen := map[string]int{}, map[string]bool{}
	files := make([]shareMember, 0, len(ids))
	// Keep the selection as the outer input. An inner join can scan every
	// indexed file on a drive for each selected ID.
	rows := s.rows(`SELECT f.path FROM json_each(?) a
 LEFT JOIN files f ON f.id=a.value AND f.vid=? ORDER BY a.key`, jsonText(ids), v.ID)
	require(len(rows) == len(ids), 404, "File unavailable")
	for i, id := range ids {
		require(!seen[id], 400, "Select distinct files")
		seen[id] = true
		p, ok := rows[i]["path"].(string)
		require(ok, 404, "File unavailable")
		st := v.inspect(p, false)
		require(!st.IsDir(), 400, "Select only files from one drive")
		name := path.Base(p)
		key := strings.ToLower(name)
		alias := name
		for used[strings.ToLower(alias)] != 0 {
			used[key]++
			ext := path.Ext(name)
			alias = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), used[key], ext)
			if !safeName(alias) {
				// Leave room for a suffix even at the filesystem's name limit.
				alias = fmt.Sprintf("File %d (%d)", len(files)+1, used[key])
				if safeName(alias + ext) {
					alias += ext
				}
			}
		}
		used[strings.ToLower(alias)] = 1
		files = append(files, shareMember{id, p, linkIdentity(st), alias})
	}
	return files
}

func selectionAliases(members []shareMember) []string {
	names := make([]string, len(members))
	for i, member := range members {
		names[i] = member.alias
	}
	return names
}

func (s *Server) selection(id, vid string) []shareMember {
	rows, err := s.db.Query(`SELECT f.id,f.path,m.identity,m.alias
 FROM share_items m JOIN files f ON f.id=m.fid
 WHERE m.share=? AND f.vid=? ORDER BY m.seq`, id, vid)
	check(err)
	defer rows.Close()
	var files []shareMember
	for rows.Next() {
		var f shareMember
		check(rows.Scan(&f.id, &f.p, &f.identity, &f.alias))
		files = append(files, f)
	}
	check(rows.Err())
	return files
}

func (f shareMember) inspect(v volume) fs.FileInfo {
	st := v.inspect(f.p, false)
	require(!st.IsDir() && linkIdentity(st) == f.identity, 404, "Shared file unavailable")
	return st
}

func selectionAllowed(v volume, files []shareMember, rights int) bool {
	for _, file := range files {
		if !v.permits(file.p, rights) {
			return false
		}
	}
	return true
}

func (f shareMember) item(v volume) item {
	st := f.inspect(v)
	return item{Path: f.alias, Name: f.alias, Size: st.Size(), Modified: st.ModTime().UnixMilli()}
}

func (s *Server) selectionFiles(link publicShare) (volume, []shareMember) {
	var vid string
	check(s.db.QueryRow("SELECT vid FROM files WHERE id=?", link.fid).Scan(&vid))
	v := s.access(link.owner, vid, List|Read|Share)
	files := s.selection(link.id, vid)
	require(len(files) > 1 && setIdentity(len(files)) == link.identity, 404, "Link unavailable")
	require(selectionAllowed(v, files, List|Read|Share), 403, "Permission denied")
	return v, files
}

// A selection behaves like a flat, read-only virtual folder. Resolve guest
// input solely as an alias, never as a path on the creator's drive.
func (s *Server) serveSelection(w http.ResponseWriter, r *http.Request, link publicShare, need int) {
	require(r.Method == http.MethodGet || r.Method == http.MethodHead, 403, "Permission denied")
	require(link.permissions & ^(guestRead|guestGet) == 0 && link.permissions&need == need, 403, "Permission denied")
	v, files := s.selectionFiles(link)
	action := publicAction(r)
	q := r.URL.Query()
	name := q.Get("path")
	if r.Pattern == namedPublicDownload {
		name = publicFilePath(r)
	}
	switch {
	case action == "":
		respond(w, object{"name": fmt.Sprintf("%d shared files", len(files)), "folder": true, "selection": true, "permissions": link.permissions, "expires": link.expires})
	case action == "/files" && name == "":
		start := 0
		if cursor := q.Get("cursor"); cursor != "" {
			n, err := strconv.Atoi(cursor)
			require(err == nil && n >= 0 && n < len(files), 400, "Invalid cursor")
			start = n
		}
		end := min(len(files), start+200)
		page := make([]item, 0, end-start)
		for _, f := range files[start:end] {
			page = append(page, f.item(v))
		}
		cursor := ""
		if end < len(files) {
			cursor = strconv.Itoa(end)
		}
		respond(w, object{"items": page, "total": len(files), "cursor": cursor})
	case action == "/download" && name == "":
		selectionZIP(w, r, v, files)
	case action == "/files" || action == "/download" || action == "/preview":
		for _, f := range files {
			if f.alias == name {
				if action == "/files" {
					respond(w, object{"item": f.item(v)})
				} else if action == "/preview" {
					s.guestPreviewFile(w, r, v, f.p, f.inspect(v), f.alias, link)
				} else {
					serveSharedFile(w, r, v, f.p, f.inspect(v), f.alias, false)
				}
				return
			}
		}
		fail(404, "Shared file unavailable")
	default:
		fail(403, "Permission denied")
	}
}

func selectionZIP(w http.ResponseWriter, r *http.Request, v volume, files []shareMember) {
	// Fail before streaming on a stale selection. Re-check each opened file
	// so a replacement during the download cannot enter the archive.
	for _, f := range files {
		check(r.Context().Err())
		f.inspect(v)
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="Shared files.zip"`)
	if r.Method == http.MethodHead {
		return
	}
	z := zip.NewWriter(w)
	for _, f := range files {
		check(r.Context().Err())
		func() {
			file, err := v.Root.Open(f.p)
			check(err)
			defer file.Close()
			st, err := file.Stat()
			check(err)
			require(linkIdentity(st) == f.identity, 404, "Shared file unavailable")
			header, err := zip.FileInfoHeader(st)
			check(err)
			header.Name = f.alias
			out, err := z.CreateHeader(header)
			check(err)
			_, err = io.CopyN(out, file, st.Size())
			check(err)
		}()
	}
	check(z.Close())
}
