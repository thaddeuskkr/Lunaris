package server

import (
	"database/sql"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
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
	v.Rights = v.rightsAt(p)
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
	v.prefix = path.Join(v.prefix, p)
	return v
}

func linkedDownload(w http.ResponseWriter, r *http.Request, v volume, p string, st fs.FileInfo) {
	if !st.IsDir() {
		serveSharedFile(w, r, v, p, st, p, false)
		return
	}
	require(v.permits(p, List|Read), 403, "List permission required")
	v.required |= List | Read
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

func shareExpiry(from, ttl int64) int64 {
	require(ttl >= 0 && ttl <= 365*86400, 400, "Choose an expiry within one year or no expiry")
	if ttl == 0 {
		return 0
	}
	return from + ttl
}

func publicDownloadURL(r *http.Request, secret, file string) string {
	return publicOrigin(r) + "/api/v1/public/" + secret + "/download/" + url.PathEscape(path.Base(file))
}

func (s *Server) linkRoutes() {
	s.storageRoute("GET /api/v1/items/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		id := r.PathValue("id")
		v, p, st := s.linkedItem(u, id, List)
		require(st.IsDir() || v.Rights&Read != 0, 403, "Read permission required")
		items := []item{liveItem(p, st)}
		items[0].ID, items[0].Rights = id, v.Rights
		s.loadMarkings(r.Context(), v, u.ID, items, false)
		if items[0].Photo != nil && items[0].Photo.Pair != nil {
			s.tx(func(t *sql.Tx) { photoIDs(t, v.ID, &items[0]) })
		}
		respond(w, object{"volume": v.ID, "item": items[0]})
	})
	s.storageRoute("GET /api/v1/downloads/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		v, p, st := s.linkedItem(u, r.PathValue("id"), Read)
		linkedDownload(w, r, v, p, st)
		if r.Method == "GET" {
			s.auditFile(v, u.ID, "download", p, "")
		}
	})
	s.storageRoute("POST /api/v1/shares", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			ID, Password, Label string
			IDs                 []string
			TTL                 int64
			Permissions         *int
			Watermark           *watermark
			FolderWatermark     string
		}
		decode(r, &in)
		label := shareLabel(in.Label)
		if in.IDs != nil {
			require(in.ID == "" && len(in.IDs) >= 2 && len(in.IDs) <= 5000, 400, "Select 2–5000 files")
			in.ID = in.IDs[0]
		}
		rights := guestGet
		if in.Permissions != nil {
			rights = *in.Permissions
		}
		if in.IDs != nil {
			checkSetPermissions(rights)
		}
		hash := ""
		if in.Password != "" {
			defer s.passwordGate(r, "create share")()
			hash = s.settings.Load().PasswordPolicies.SharedLinks.hash(in.Password)
		}
		id, secret := token(), token()
		s.mu.Lock()
		defer s.mu.Unlock()
		v, p, st := s.linkedItem(u, in.ID, List|Read|Share)
		identity := linkIdentity(st)
		var members []shareMember
		if in.IDs != nil {
			members = s.newSelection(v, in.IDs)
			identity = setIdentity(len(members))
		} else {
			checkPermissions(v, p, st.IsDir(), rights)
		}
		if in.Watermark == nil {
			folder := ""
			if st.IsDir() && in.IDs == nil {
				folder = in.ID
			}
			mark, _ := s.watermarkDefaults(u.ID, folder)
			in.Watermark = &mark
		}
		created := now()
		expires := shareExpiry(created, in.TTL)
		s.tx(func(t *sql.Tx) {
			run(t, "INSERT INTO shares(id,secret,uid,fid,identity,password,created,expires) VALUES(?,?,?,?,?,?,?,?)",
				id, digest(secret), u.ID, in.ID, identity, hash, created, expires)
			run(t, "INSERT INTO share_permissions VALUES(?,?)", id, rights)
			for seq, member := range members {
				run(t, "INSERT INTO share_items(share,seq,fid,identity,alias) VALUES(?,?,?,?,?)",
					id, seq, member.id, member.identity, member.alias)
			}
			saveShareLabel(t, id, label)
			saveWatermark(t, id, u.ID, in.ID, in.Watermark, in.FolderWatermark, st.IsDir() && in.IDs == nil)
		})
		s.auditFile(v, u.ID, "Create link", p, "")
		result := object{"id": id, "label": label, "url": publicOrigin(r) + "/s/" + secret, "expires": expires, "permissions": rights}
		if len(members) > 0 {
			result["aliases"] = selectionAliases(members)
		} else if !st.IsDir() && rights&guestGet != 0 {
			result["downloadUrl"] = publicDownloadURL(r, secret, p)
		}
		respond(w, result)
	})
	s.storageRoute("PUT /api/v1/shares/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			Permissions     int
			Watermark       *watermark
			FolderWatermark string
			Label           *string
			TTL             *int64
		}
		decode(r, &in)
		s.mu.Lock()
		defer s.mu.Unlock()
		var fid, identity string
		id := r.PathValue("id")
		check(s.db.QueryRow("SELECT fid,identity FROM shares WHERE id=? AND uid=? AND (expires=0 OR expires>?)", id, u.ID, now()).Scan(&fid, &identity))
		v, p, st := s.linkedItem(u, fid, List|Read|Share)
		if strings.HasPrefix(identity, "set:") {
			checkSetPermissions(in.Permissions)
			members := s.selection(id, v.ID)
			require(setIdentity(len(members)) == identity, 404, "Link unavailable")
			for _, f := range members {
				f.inspect(v)
			}
		} else {
			require(linkIdentity(st) == identity, 404, "Link unavailable")
			checkPermissions(v, p, st.IsDir(), in.Permissions)
		}
		s.tx(func(t *sql.Tx) {
			saveWatermark(t, id, u.ID, fid, in.Watermark, in.FolderWatermark, st.IsDir() && !strings.HasPrefix(identity, "set:"))
			if in.TTL != nil {
				at := now()
				res := run(t, "UPDATE shares SET expires=? WHERE id=? AND (expires=0 OR expires>?)", shareExpiry(at, *in.TTL), id, at)
				require(rowsAffected(res) == 1, 404, "Link unavailable")
			}
			run(t, "UPDATE share_permissions SET rights=? WHERE share=?", in.Permissions, id)
			if in.Label != nil {
				saveShareLabel(t, id, shareLabel(*in.Label))
			}
		})
		s.auditFile(v, u.ID, "Change link", p, "")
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
		links := s.rows(`SELECT l.id,l.fid,l.created,l.expires,COALESCE(m.value,'') watermark,COALESCE(a.views,0) views,COALESCE(a.downloads,0) downloads,COALESCE(a.uploads,0) uploads,COALESCE(a.last,0) lastActivity,l.password<>'' AS protected,f.vid,f.path,l.identity,l.identity LIKE 'dir:%' AS folder, g.rights AS permissions,COALESCE(b.label,'') AS label
 FROM shares l JOIN files f ON l.fid=f.id JOIN share_permissions g ON g.share=l.id LEFT JOIN share_activity a ON a.share=l.id
 LEFT JOIN share_labels b ON b.share=l.id LEFT JOIN share_watermarks m ON m.share=l.id
 WHERE l.uid=? AND (l.expires=0 OR l.expires>?) ORDER BY l.created DESC,l.id`, u.ID, now())
		for _, link := range links {
			link["watermark"] = decodeWatermark(link["watermark"].(string))
			link["effective"] = 0
			if v, ok := drives[link["vid"].(string)]; ok {
				p := link["path"].(string)
				identity := link["identity"].(string)
				var available int
				if strings.HasPrefix(identity, "set:") {
					members := s.selection(link["id"].(string), v.ID)
					if setIdentity(len(members)) == identity && selectionAllowed(v, members, List) {
						selectionDetails(link, v.Name, members)
						link["aliases"] = selectionAliases(members)
						available = guestRead | guestGet
						for _, member := range members {
							available &= shareAvailable(v, member.p, member.identity, true)
						}
					}
				} else if v.permits(p, List) {
					available = shareAvailable(v, p, identity, false)
					link["location"] = v.Name + " / " + p
				}
				link["available"] = available
				link["effective"] = int(link["permissions"].(int64)) & available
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
		require(rowsAffected(res) == 1, 404, "Link not found")
		s.audit(u.ID, "Revoke link", "")
		respond(w, true)
	})
	s.adminShareRoutes()
	s.guestRoutes()
	s.entryRoute("POST /api/v1/public/{token}", s.unlockLink)
}

// Listing must still permit revocation if a target has gone away or is blocked.
// The caller verified List access. Never expose metadata from a replacement.
func shareAvailable(v volume, p, identity string, member bool) int {
	defer func() {
		switch e := recover().(type) {
		case nil, fault, *os.PathError:
			// A failed inspection means no actions are currently available.
		default:
			panic(e)
		}
	}()
	v.required = List | Read | Share
	st := v.inspect(p, true)
	if st == nil || linkIdentity(st) != identity {
		return 0
	}
	v.Rights = v.rightsAt(p)
	rights := guestPermissions(v, st.IsDir())
	if !member && !st.IsDir() && !guestPreviewable(p) && !strings.EqualFold(path.Ext(p), ".pdf") {
		rights &^= guestRead
	}
	return rights
}

type linkAccess struct {
	Direct      int    `json:"direct"`
	Inherited   int    `json:"inherited"`
	Permissions int    `json:"permissions"`
	Ancestor    string `json:"ancestor,omitempty"`
	Recipients  int    `json:"recipients,omitempty"`
}

// Return only the caller's active shares relevant to a page of directory entries.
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
	allowedSets := map[string]bool{}
	for _, link := range s.rows(`SELECT f.path,l.identity,g.rights,'' AS collection FROM shares l
 JOIN files f ON f.id=l.fid JOIN share_permissions g ON g.share=l.id
 WHERE l.uid=?1 AND f.vid=?2 AND (l.expires=0 OR l.expires>?3) AND l.identity NOT LIKE 'set:%'
 UNION ALL SELECT f.path,m.identity,g.rights,l.id FROM shares l
 JOIN share_items m ON m.share=l.id JOIN files f ON f.id=m.fid JOIN share_permissions g ON g.share=l.id
 WHERE l.uid=?1 AND f.vid=?2 AND (l.expires=0 OR l.expires>?3)`, u.ID, v.ID, now()) {
		p := link["path"].(string)
		if !wanted[p] {
			continue
		}
		collection := link["collection"].(string)
		if collection != "" {
			if _, checked := allowedSets[collection]; !checked {
				allowedSets[collection] = selectionAllowed(v, s.selection(collection, v.ID), List|Read|Share)
			}
			if !allowedSets[collection] {
				continue
			}
		}
		identity := link["identity"].(string)
		rights := int(link["rights"].(int64)) & shareAvailable(v, p, identity, collection != "")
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
	// Group by identity and access to avoid a stat per person.
	for _, grant := range s.rows(`SELECT path,identity,count(*) recipients,rights & ?6 AS mask
 FROM (`+activeDirectShares+` AND f.path IN (SELECT value FROM json_each(?5)))
 GROUP BY path,identity,mask`, u.ID, v.ID, s.settings.Load().OIDC.Only, directDelegate, jsonText(in.Paths), directView|directUpload) {
		p := grant["path"].(string)
		if int(grant["mask"].(int64))&allowedDirect(v.rightsAt(p)) == 0 ||
			shareAvailable(v, p, grant["identity"].(string), false) == 0 {
			continue
		}
		entry := direct[p]
		entry.Recipients += int(grant["recipients"].(int64))
		direct[p] = entry
	}
	result := make(map[string]linkAccess)
	for _, p := range in.Paths {
		local := v
		local.Rights = v.rightsAt(p)
		allowed := guestPermissions(local, true)
		entry := direct[p]
		for dir := parent(p); dir != ""; dir = parent(dir) {
			if folder, ok := folders[dir]; ok && folder.Permissions&allowed != 0 {
				entry.Inherited += folder.Inherited
				entry.Permissions |= folder.Permissions & allowed
				if entry.Ancestor == "" {
					entry.Ancestor = dir
				}
			}
		}
		if entry.Inherited > 0 || entry.Direct > 0 || entry.Recipients > 0 {
			result[p] = entry
		}
	}
	respond(w, result)
}

type publicShare struct {
	recipient               string
	direct                  int
	watermark               string
	id, fid, identity, hash string
	expires                 int64
	owner                   user
	permissions             int
}

func (s *Server) lookupShare(r *http.Request) publicShare {
	key := r.PathValue("token")
	if id, ok := strings.CutPrefix(key, "saved-"); ok {
		// A saved public link is an account bookmark, never a bearer token.
		u := s.current(r)
		require(u.ID != "" && u.device == nil, 404, "Link unavailable")
		return s.savedPublicLink(id, u.ID)
	}
	return s.publicLinkByDigest(digest(key))
}

func (s *Server) savedPublicLink(id, uid string) publicShare {
	var secret string
	check(s.db.QueryRow("SELECT l.secret FROM shared_library a JOIN shares l ON l.id=a.link WHERE a.id=? AND a.uid=?", id, uid).Scan(&secret))
	return s.publicLinkByDigest(secret)
}

func (s *Server) publicLinkByDigest(secret string) publicShare {
	var link publicShare
	require(s.settings.Load().Revision > 0, 404, "Link unavailable")
	check(s.db.QueryRow(`SELECT l.id,l.fid,l.identity,l.password,l.expires,u.id,u.admin,g.rights,coalesce(m.value,'')
 FROM shares l JOIN users u ON u.id=l.uid JOIN share_permissions g ON g.share=l.id LEFT JOIN share_watermarks m ON m.share=l.id WHERE l.secret=? AND (l.expires=0 OR l.expires>?)
 AND u.disabled=0 AND (?=0 OR u.subject IS NOT NULL)`, secret, now(), s.settings.Load().OIDC.Only).
		Scan(&link.id, &link.fid, &link.identity, &link.hash, &link.expires, &link.owner.ID, &link.owner.Admin, &link.permissions, &link.watermark))
	return link
}

func (s *Server) unlockLink(w http.ResponseWriter, r *http.Request) {
	var in struct{ Password string }
	decode(r, &in)
	link := s.lookupShare(r)
	require(link.hash != "", 400, "No password needed")
	defer s.passwordGate(r, "unlock share")()
	require(len(in.Password) <= maxPasswordBytes && bcrypt.CompareHashAndPassword([]byte(link.hash), []byte(in.Password)) == nil, 403, "Incorrect password")
	key := token()
	run(s.db, "INSERT INTO share_sessions VALUES(?,?,?)", digest(key), link.id, now()+3600)
	http.SetCookie(w, &http.Cookie{Name: "unlocked", Value: key, Path: r.URL.Path, HttpOnly: true, Secure: secureOrigin(r), SameSite: http.SameSiteLaxMode, MaxAge: 3600})
	respond(w, true)
}
