package server

import (
	"database/sql"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
	"syscall"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
)

// Resolve the current path on each request. An item ID never grants access.
func (s *Server) linkedItem(u user, id string, rights int) (volume, string, fs.FileInfo) {
	var vid, p string
	check(s.db.QueryRow("SELECT vid,path FROM files WHERE id=?", id).Scan(&vid, &p))
	v := s.access(u, vid, rights)
	st := v.inspect(p, false)
	return v, p, st
}

// Directory contents are live. A replacement file must be explicitly shared again.
func linkIdentity(st fs.FileInfo) string {
	stat := st.Sys().(*syscall.Stat_t)
	if st.IsDir() {
		return fmt.Sprintf("dir:%d:%d", stat.Dev, stat.Ino)
	}
	return fmt.Sprintf("file:%d:%s", stat.Dev, stamp(st))
}

func folderScope(v volume, p string, st fs.FileInfo) volume {
	root, err := v.Root.OpenRoot(p)
	check(err)
	opened, err := root.Lstat(".")
	if err != nil || !os.SameFile(st, opened) {
		root.Close()
		fail(404, "Folder changed")
	}
	v.Root = root
	return v
}

func linkedDownload(w http.ResponseWriter, r *http.Request, v volume, p string, st fs.FileInfo) {
	if !st.IsDir() {
		f, err := v.Root.Open(p)
		check(err)
		defer f.Close()
		opened, err := f.Stat()
		check(err)
		require(linkIdentity(opened) == linkIdentity(st), 404, "File changed")
		serve(w, r, p, opened, f, false)
		return
	}
	require(v.Rights&List != 0, 403, "List permission required")
	// Pin the shared directory, even if it moves during a long ZIP download.
	v = folderScope(v, p, st)
	defer v.Root.Close()
	if r.Method == http.MethodHead {
		// Validate a browser download without walking or compressing the folder.
		w.Header().Set("Content-Type", "application/zip")
		return
	}
	streamArchive(w, r, v, []string{""}, path.Base(p)+".zip", path.Base(p))
}

func shareLabel(value string) string {
	value = strings.TrimSpace(value)
	require(utf8.RuneCountInString(value) <= 80 && !strings.ContainsAny(value, "\x00\r\n"), 400, "Use one line of up to 80 characters for the label")
	return value
}

func saveShareLabel(t *sql.Tx, id, label string) {
	if label == "" {
		run(t, "DELETE FROM share_labels WHERE share=?", id)
	} else {
		run(t, "INSERT INTO share_labels VALUES(?,?) ON CONFLICT(share) DO UPDATE SET label=excluded.label", id, label)
	}
}

func (s *Server) linkRoutes() {
	s.storageRoute("GET /api/v1/items/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		id := r.PathValue("id")
		v, p, st := s.linkedItem(u, id, List)
		require(st.IsDir() || v.Rights&Read != 0, 403, "Read permission required")
		respond(w, object{"volume": v.ID, "item": item{ID: id, Path: p, Name: path.Base(p), Dir: st.IsDir(), Size: st.Size(), Modified: st.ModTime().UnixMilli()}})
	})
	s.storageRoute("GET /api/v1/downloads/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		v, p, st := s.linkedItem(u, r.PathValue("id"), Read)
		linkedDownload(w, r, v, p, st)
	})
	s.storageRoute("POST /api/v1/shares", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			ID, Password, Label string
			TTL                 int64
			Permissions         *int
		}
		decode(r, &in)
		label := shareLabel(in.Label)
		require(in.TTL >= 0 && in.TTL <= 365*86400, 400, "Choose an expiry within one year or no expiry")
		v, p, st := s.linkedItem(u, in.ID, List|Read|Share)
		rights := guestGet
		if in.Permissions != nil {
			rights = *in.Permissions
		}
		checkPermissions(v, p, st.IsDir(), rights)
		identity := linkIdentity(st)
		hash := ""
		if in.Password != "" {
			defer s.passwordGate(r, "create share")()
			hash = password(in.Password)
		}
		id, secret := token(), token()
		created, expires := now(), int64(0)
		if in.TTL > 0 {
			expires = created + in.TTL
		}
		s.tx(func(t *sql.Tx) {
			run(t, "INSERT INTO shares(id,secret,uid,fid,identity,password,created,expires) VALUES(?,?,?,?,?,?,?,?)",
				id, digest(secret), u.ID, in.ID, identity, hash, created, expires)
			run(t, "INSERT INTO share_permissions VALUES(?,?)", id, rights)
			saveShareLabel(t, id, label)
		})
		respond(w, object{"id": id, "label": label, "url": s.Config.URL + "/s/" + secret, "expires": expires, "permissions": rights})
	})
	s.storageRoute("PUT /api/v1/shares/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			Permissions int
			Label       *string
		}
		decode(r, &in)
		s.mu.Lock()
		defer s.mu.Unlock()
		var fid, identity string
		id := r.PathValue("id")
		check(s.db.QueryRow("SELECT fid,identity FROM shares WHERE id=? AND uid=? AND (expires=0 OR expires>?)", id, u.ID, now()).Scan(&fid, &identity))
		v, p, st := s.linkedItem(u, fid, List|Read|Share)
		require(linkIdentity(st) == identity, 404, "Link unavailable")
		checkPermissions(v, p, st.IsDir(), in.Permissions)
		s.tx(func(t *sql.Tx) {
			run(t, "UPDATE share_permissions SET rights=? WHERE share=?", in.Permissions, id)
			if in.Label != nil {
				saveShareLabel(t, id, shareLabel(*in.Label))
			}
		})
		respond(w, true)
	})
	s.storageRoute("POST /api/v1/shares/status", s.shareStatus)
	s.storageRoute("GET /api/v1/shares", func(w http.ResponseWriter, r *http.Request, u user) {
		// Keep revocation available even after a grant is removed. Do not return
		// filenames from drives the caller may no longer be allowed to list.
		drives := map[string]volume{}
		for _, v := range s.profileVolumes(u) {
			if v.Rights&List != 0 {
				drives[v.ID] = v
			}
		}
		links := s.rows(`SELECT l.id,l.fid,l.created,l.expires,l.password<>'' AS protected,f.vid,f.path,l.identity,l.identity LIKE 'dir:%' AS folder, g.rights AS permissions,COALESCE(b.label,'') AS label
 FROM shares l JOIN files f ON l.fid=f.id JOIN share_permissions g ON g.share=l.id
 LEFT JOIN share_labels b ON b.share=l.id
 WHERE l.uid=? AND (l.expires=0 OR l.expires>?) ORDER BY l.created DESC,l.id`, u.ID, now())
		for _, link := range links {
			link["effective"] = 0
			if v, ok := drives[link["vid"].(string)]; ok {
				p := link["path"].(string)
				available := shareAvailable(v, p, link["identity"].(string))
				link["available"] = available
				link["effective"] = int(link["permissions"].(int64)) & available
				link["location"] = v.Name + " / " + p
			}
			delete(link, "identity")
			delete(link, "vid")
			delete(link, "path")
		}
		respond(w, links)
	})
	s.route("DELETE /api/v1/shares/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		s.mu.Lock()
		defer s.mu.Unlock()
		res := run(s.db, "DELETE FROM shares WHERE uid=? AND id=?", u.ID, r.PathValue("id"))
		n, err := res.RowsAffected()
		check(err)
		require(n == 1, 404, "Link not found")
		respond(w, true)
	})
	s.guestRoutes()
	s.mux.HandleFunc("POST /api/v1/public/{token}", s.unlockLink)
}

// Listing must still permit revocation if a target has gone away or is blocked.
// The caller verified List access. Never expose metadata from a replacement.
func shareAvailable(v volume, p, identity string) int {
	defer func() {
		switch e := recover().(type) {
		case nil, fault, *os.PathError:
			// A failed inspection means no actions are currently available.
		default:
			panic(e)
		}
	}()
	st := v.inspect(p, true)
	if st == nil || linkIdentity(st) != identity {
		return 0
	}
	rights := guestPermissions(v, st.IsDir())
	if !st.IsDir() && !guestPreviewable(p) {
		rights &^= guestRead
	}
	return rights
}

type linkAccess struct {
	Direct      int    `json:"direct"`
	Inherited   int    `json:"inherited"`
	Permissions int    `json:"permissions"`
	Ancestor    string `json:"ancestor,omitempty"`
}

// Return only the caller's active links relevant to a page of directory entries.
// Resolve parents at path boundaries, including for search results from other folders.
func (s *Server) shareStatus(w http.ResponseWriter, r *http.Request, u user) {
	var in struct {
		Volume string
		Paths  []string
	}
	decode(r, &in)
	v := s.access(u, in.Volume, List)
	require(len(in.Paths) > 0 && len(in.Paths) <= 201, 400, "Choose up to 201 paths")
	wanted := make(map[string]bool)
	for _, p := range in.Paths {
		valid(p)
		for ; p != "" && !wanted[p]; p = parent(p) {
			wanted[p] = true
		}
	}
	direct := make(map[string]linkAccess)
	folders := make(map[string]linkAccess)
	for _, link := range s.rows(`SELECT f.path,l.identity,g.rights FROM shares l
 JOIN files f ON f.id=l.fid JOIN share_permissions g ON g.share=l.id
 WHERE l.uid=? AND f.vid=? AND (l.expires=0 OR l.expires>?)`, u.ID, v.ID, now()) {
		p := link["path"].(string)
		if !wanted[p] {
			continue
		}
		identity := link["identity"].(string)
		rights := int(link["rights"].(int64)) & shareAvailable(v, p, identity)
		if rights == 0 {
			continue
		}
		entry := direct[p]
		entry.Direct++
		entry.Permissions |= rights
		direct[p] = entry
		if strings.HasPrefix(identity, "dir:") && rights != guestWrite {
			// Blind uploads can only write directly into the shared folder.
			if rights&guestRead == 0 {
				rights &^= guestWrite
			}
			folder := folders[p]
			folder.Inherited++
			folder.Permissions |= rights
			folders[p] = folder
		}
	}
	result := make(map[string]linkAccess)
	for _, p := range in.Paths {
		entry := direct[p]
		for dir := parent(p); dir != ""; dir = parent(dir) {
			if folder, ok := folders[dir]; ok {
				entry.Inherited += folder.Inherited
				entry.Permissions |= folder.Permissions
				if entry.Ancestor == "" {
					entry.Ancestor = dir
				}
			}
		}
		if entry.Inherited > 0 || entry.Direct > 0 {
			result[p] = entry
		}
	}
	respond(w, result)
}

type publicShare struct {
	id, fid, identity, hash string
	expires                 int64
	owner                   user
	permissions             int
}

func (s *Server) lookupShare(r *http.Request) publicShare {
	var link publicShare
	require(s.settings.Load().Revision > 0, 404, "Link unavailable")
	check(s.db.QueryRow(`SELECT l.id,l.fid,l.identity,l.password,l.expires,u.id,u.admin,g.rights
 FROM shares l JOIN users u ON u.id=l.uid JOIN share_permissions g ON g.share=l.id WHERE l.secret=? AND (l.expires=0 OR l.expires>?)
 AND u.disabled=0 AND (?=0 OR u.subject IS NOT NULL)`, digest(r.PathValue("token")), now(), s.settings.Load().OIDC.Only).
		Scan(&link.id, &link.fid, &link.identity, &link.hash, &link.expires, &link.owner.ID, &link.owner.Admin, &link.permissions))
	return link
}

func (s *Server) unlockLink(w http.ResponseWriter, r *http.Request) {
	var in struct{ Password string }
	decode(r, &in)
	link := s.lookupShare(r)
	require(link.hash != "", 400, "No password needed")
	defer s.passwordGate(r, "unlock share")()
	require(len(in.Password) <= 72 && bcrypt.CompareHashAndPassword([]byte(link.hash), []byte(in.Password)) == nil, 403, "Incorrect password")
	key := token()
	run(s.db, "INSERT INTO share_sessions VALUES(?,?,?)", digest(key), link.id, now()+3600)
	http.SetCookie(w, &http.Cookie{Name: "unlocked", Value: key, Path: r.URL.Path, HttpOnly: true, Secure: strings.HasPrefix(s.Config.URL, "https://"), SameSite: http.SameSiteLaxMode, MaxAge: 3600})
	respond(w, true)
}
