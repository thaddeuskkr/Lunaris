package server

import (
	"crypto/sha256"
	"database/sql"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"time"
)

// Permissions in a direct share apply only inside the selected subtree.
// Resolve on the original drive for mutations so metadata, history and
// quotas use the same paths as normal workspace operations.
func (g guestTarget) directPath(rel string, need int) (volume, string, fs.FileInfo) {
	valid(rel)
	require(rel == "" || g.info.IsDir(), 400, "Invalid file path")
	p := path.Join(g.root, rel)
	v := g.drive
	v.required |= need
	st := v.inspect(p, false)
	return v, p, st
}

func (s *Server) directAction(w http.ResponseWriter, r *http.Request, u user) {
	var in struct{ Op, Path, To, Destination string }
	decode(r, &in)
	need := map[string]int{"delete": directDelete, "move": directMove, "mkdir": directUpload}[in.Op]
	require(need != 0, 400, "Unknown operation")
	valid(in.To)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.withDirect(r.PathValue("id"), u, need, func(g guestTarget) {
		defer s.refreshIndex(g.drive.ID)
		switch in.Op {
		case "delete":
			v, p, _ := g.directPath(in.Path, Delete)
			s.mutateOne(r.Context(), u, v, "delete", p, "", false)
		case "mkdir":
			require(g.link.direct&directView != 0 || in.Path == "", 403, "Cannot select a subfolder")
			v, p, st := g.directPath(in.Path, Write)
			require(st.IsDir() && safeName(in.To), 400, "Choose a folder and a valid name")
			target := path.Join(p, in.To)
			if g.link.direct&directView == 0 && v.inspect(target, true) != nil {
				target = nextFreeName(v, target)
			}
			s.mutateOne(r.Context(), u, v, "mkdir", target, "", false)
		case "move":
			v, p, _ := g.directPath(in.Path, Move|Write)
			require(in.To != "", 400, "Choose a destination")
			dst := path.Join(g.root, in.To)
			if in.Destination != "" {
				s.withDirect(in.Destination, u, directEdit, func(to guestTarget) {
					require(to.link.owner.ID == g.link.owner.ID && to.drive.ID == v.ID && to.info.IsDir(), 403, "Choose a shared folder on the same drive.")
					dst = path.Join(to.root, in.To)
					require(v.permits(dst, List|Read|Share|Write|Move|Delete), 403, "Destination not writable.")
				})
			} else if in.Path == "" {
				require(safeName(in.To), 400, "Only the name can change at this level")
				dst = path.Join(parent(p), in.To)
			}
			require(v.inspect(parent(dst), false).IsDir(), 409, "Choose an existing destination folder.")
			s.mutateOne(r.Context(), u, v, "move", p, dst, false)
		}
	})
	respond(w, true)
}

// Private drives belong to their account. On a shared drive only the
// recorded uploader, or an administrator for an unowned file, can offer it.
func (s *Server) canTransfer(owner user, v volume, p string, dir bool) bool {
	if v.Personal {
		return true
	}
	if dir || !v.permits(p, List|Read|Share|Move|Write|Delete) {
		return false
	}
	var uid string
	if !scanOptional(s.db.QueryRow("SELECT o.uid FROM ownership o JOIN files f ON f.id=o.fid WHERE f.vid=? AND f.path=?", v.ID, p), &uid) {
		return owner.Admin
	}
	return uid == owner.ID
}
func (s *Server) transferDirect(w http.ResponseWriter, r *http.Request, u user) {
	var in struct{ Action string }
	decode(r, &in)
	id := r.PathValue("id")
	s.mu.Lock()
	defer s.mu.Unlock()
	var owner, recipient, fid, identity string
	var rights int
	check(s.db.QueryRow("SELECT uid,recipient,fid,identity,rights FROM direct_shares WHERE id=? AND (uid=? OR recipient=?)", id, u.ID, u.ID).Scan(&owner, &recipient, &fid, &identity, &rights))
	switch in.Action {
	case "cancel", "decline":
		require(in.Action == "cancel" && u.ID == owner || in.Action == "decline" && u.ID == recipient, 403, "Permission denied")
		s.tx(func(t *sql.Tx) {
			run(t, "DELETE FROM ownership_offers WHERE share=?", id)
			run(t, "DELETE FROM share_mail WHERE share=? AND kind='transfer'", id)
		})
		s.audit(u.ID, "Withdraw ownership request", "")
	case "request":
		require(rights&directView != 0, 403, "Grant View before offering ownership.")
		require(u.ID == owner, 403, "Only the owner can offer this item.")
		v, p, st := s.linkedItem(u, fid, List|Read|Share)
		require(linkIdentity(st) == identity, 409, "Item changed")
		require(s.canTransfer(u, v, p, st.IsDir()), 403, "Only the owner can offer this item.")
		require(s.exists("SELECT 1 FROM users WHERE id=? AND disabled=0 AND (?=0 OR subject IS NOT NULL)", recipient, s.settings.Load().OIDC.Only), 409, "Recipient unavailable")
		s.tx(func(t *sql.Tx) {
			run(t, "INSERT OR IGNORE INTO ownership_offers(share,fid,created) VALUES(?,?,?)", id, fid, now())
			var changed int
			check(t.QueryRow("SELECT changes()").Scan(&changed))
			require(changed == 1, 409, "An ownership request is already pending for this item.")
			enqueueMail(t, s.mailSettings(t), token(), id, "transfer")
		})
		s.signalMail()
		s.auditFile(v, u.ID, "Offer ownership", p, "")
	case "accept":
		require(u.ID == recipient, 403, "Only the recipient can accept.")
		require(s.exists("SELECT 1 FROM ownership_offers WHERE share=?", id), 409, "This offer is no longer available.")
		require(u.home != nil, 409, "Private files unavailable.")
		s.withDirect(id, u, directView, func(g guestTarget) {
			require(s.canTransfer(g.link.owner, g.drive, g.root, g.info.IsDir()), 403, "Ownership changed.")
			target := s.access(u, u.home.ID, List|Read|Write)
			from := g.drive
			from.required |= Move | Write | Delete
			dst := path.Base(g.root)
			if target.inspect(dst, true) != nil {
				dst = nextFreeName(target, dst)
			}
			defer s.refreshIndex(from.ID)
			defer s.refreshIndex(target.ID)
			s.crossDrive(r.Context(), u, from, target, g.root, dst, true)
			s.audit(u.ID, "Accept ownership", "")
			respond(w, object{"name": dst})
		})
		return
	default:
		fail(400, "Unknown transfer action")
	}
	respond(w, true)
}

func fileRevision(v volume, p string, st fs.FileInfo) string {
	return digest(v.ID + "\x00" + p + "\x00" + linkIdentity(st))
}

func (s *Server) directText(w http.ResponseWriter, r *http.Request, u user) {
	s.withDirect(r.PathValue("id"), u, directEdit, func(g guestTarget) {
		v, p, st := g.directPath(r.URL.Query().Get("path"), Write|Delete)
		require(st.Mode().IsRegular(), 400, "Select a file")
		expires := s.davLockExpiry(v, p)
		out := object{"revision": fileRevision(v, p, st), "webdavLocked": expires != 0, "webdavLockExpires": expires}
		if textName(p) && st.Size() <= textLimit {
			data := textWindow(v, p, st, textLimit)
			if validText(data) {
				out["text"] = string(data)
				out["revision"] = textVersion(v, p, st, data)
			}
		}
		respond(w, out)
	})
}

func (g guestTarget) writeTarget(rel, expected string) (volume, string, string) {
	v, p, st := g.directPath(rel, Write|Delete)
	require(st.Mode().IsRegular(), 400, "Select a file")
	rev := fileRevision(v, p, st)
	if textName(p) && st.Size() <= textLimit {
		data := textWindow(v, p, st, textLimit)
		if validText(data) {
			rev = textVersion(v, p, st, data)
		}
	}
	require(expected == "\""+rev+"\"", 412, "File changed. Reopen it before saving.")
	return v, p, linkIdentity(st)
}

func (s *Server) directWrite(w http.ResponseWriter, r *http.Request, u user) {
	if r.URL.Query().Has("name") {
		s.withSharedUpload(w, r, func(g guestTarget) { s.guestUpload(w, r, g) })
		return
	}
	_, doneReading := s.accountUpload(w, r, u.ID)
	defer doneReading()
	id := r.PathValue("id")
	q := r.URL.Query()
	size := r.ContentLength
	if q.Has("document") {
		require(size <= textLimit, 413, "Keep edited files under 1 MiB.")
	}
	require(size >= 0 && size <= 8<<40, 413, "Provide a file size up to 8 TiB.")
	j := job{ID: token(), State: "guest", Size: size, Chunk: indexChunk(size), Policy: "fail"}
	lock := s.lockFor(j.ID)
	lock.Lock()
	defer lock.Unlock()
	var root *os.Root
	defer func() {
		if root != nil {
			root.Close()
		}
	}()
	var before string
	target := func(g guestTarget) (volume, string, string) {
		return g.writeTarget(q.Get("path"), r.Header.Get("If-Match"))
	}
	func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.withDirect(id, u, directEdit, func(g guestTarget) {
			v, p, identity := target(g)
			s.guardDAV(v, p, false)
			j.Path, j.Volume, j.UID, before = p, v.ID, g.link.owner.ID, identity
			if before != "" {
				j.Policy = "replace"
			}
			var err error
			root, err = v.Root.OpenRoot(".")
			check(err)
			s.admitUpload(r.Context(), g.link.owner, v, size, "")
			run(s.db, `INSERT INTO uploads(id,uid,vid,path,size,mtime,chunk,hashes,key,policy,ttl,state,created)
 VALUES(?,?,?,?,?,0,?,'','','guest',0,'guest',?)`, j.ID, j.UID, v.ID, p, size, j.Chunk, now())
		})
	}()
	f, e := root.OpenFile(j.part(), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	defer s.cleanupTransient(root, j, e == nil)
	check(e)
	defer f.Close()
	h := sha256.New()
	n, e := io.Copy(io.MultiWriter(f, h), io.LimitReader(r.Body, size+1))
	check(e)
	require(n == size, 400, "Incomplete upload")
	check(f.Sync())
	info, e := f.Stat()
	check(e)
	hashes := stagedHashes(r.Context(), j, f, h)
	s.mu.Lock()
	defer s.mu.Unlock()
	require(s.current(r).ID == u.ID, 401, "Session expired")
	s.withDirect(id, u, directEdit, func(g guestTarget) {
		v, p, original := target(g)
		require(p == j.Path && v.ID == j.Volume && original == before && g.link.owner.ID == j.UID, 409, "Destination changed")
		j.Mtime = time.Now().UnixMilli()
		s.tx(func(t *sql.Tx) {
			run(t, "DELETE FROM uploads WHERE id=? AND state='guest'", j.ID)
			insertTransient(t, j, hashes)
		})
		j.directBefore = before
		s.publishVerified(r.Context(), g.link.owner, v, j, f, info, "")
		s.auditFile(v, u.ID, "Edit shared item", p, "")
		if q.Has("document") {
			st := v.inspect(p, false)
			respond(w, object{"size": st.Size(), "modified": st.ModTime().UnixMilli(), "revision": textVersion(v, p, st, textWindow(v, p, st, textLimit))})
		} else {
			respond(w, true)
		}
	})
}
