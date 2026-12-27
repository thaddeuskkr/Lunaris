package server

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"
	"syscall"
)

func vault(id string) string { return stage + "-history-" + id }

func (s *Server) retainedBytes(vid string) int64 {
	var size int64
	check(s.db.QueryRow("SELECT coalesce(sum(size),0) FROM retained WHERE vid=? AND state IN ('stored','restoring','purging')", vid).Scan(&size))
	return size
}

// Keep the original ownership charges until purge, even for someone else's
// deletion. Restore assigns fresh file IDs and never revives a public link.
func (s *Server) planHistory(v volume, p, actor, kind, state, job string, st fs.FileInfo, size int64) string {
	id := token()
	at := now()
	s.tx(func(t *sql.Tx) {
		run(t, `INSERT INTO retained(id,vid,actor,path,kind,dir,size,created,expires,state,stamp,job)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, id, v.ID, actor, p, kind, st.IsDir(), size, at, at+int64(v.Retention)*86400, state, linkIdentity(st), job)
		if !v.Personal {
			run(t, `INSERT INTO retained_owners SELECT ?,substr(f.path,length(?)+1),o.uid,o.size
   FROM files f JOIN ownership o ON o.fid=f.id WHERE f.vid=? AND (f.path=? OR instr(f.path,?||'/')=1)`, id, p, v.ID, p, p)
		}
	})
	return id
}

func (s *Server) finishDelete(v volume, p, id string) {
	s.invalidateUsage(v.ID)
	s.tx(func(t *sql.Tx) {
		if id != "" {
			run(t, "UPDATE retained SET state='stored' WHERE id=?", id)
		}
		run(t, "DELETE FROM files WHERE vid=? AND (path=? OR instr(path,?||'/')=1)", v.ID, p, p)
		run(t, "UPDATE uploads SET state='removed' WHERE vid=? AND state='done' AND (target=? OR instr(target,?||'/')=1)", v.ID, p, p)
	})
}

func removeEmpty(v volume, p string) {
	err := v.Root.Remove(p)
	require(!errors.Is(err, syscall.ENOTEMPTY) && !errors.Is(err, syscall.EEXIST), 409, "Folder is no longer empty")
	check(err)
}

// rootsMu and mu held. Rename on the source filesystem, never fall back to
// permanent deletion if the drive cannot store an item.
func (s *Server) deleteItem(ctx context.Context, v volume, p, actor string, st fs.FileInfo, emptyOnly bool) string {
	if v.Retention == 0 {
		if emptyOnly {
			removeEmpty(v, p)
		} else {
			if err := v.Root.RemoveAll(p); err != nil {
				// Recursive deletion may have already removed some entries.
				s.invalidateUsage(v.ID)
				check(err)
			}
		}
		s.finishDelete(v, p, "")
		s.emitEvent(v, actor, "delete", p, "")
		return ""
	}
	size := st.Size()
	if st.IsDir() {
		size = v.unrestricted().size(ctx, p)
	}
	require(os.SameFile(st, v.inspect(p, false)), 409, "Item changed")
	id := s.planHistory(v, p, actor, "trash", "deleting", "", st, size)
	dst := vault(id)
	if emptyOnly && st.IsDir() {
		// Remove, unlike a rename, atomically verifies emptiness for sync clients.
		check(v.Root.Mkdir(dst, 0700))
		marker, e := v.Root.Lstat(dst)
		check(e)
		run(s.db, "UPDATE retained SET state='emptying',stamp=? WHERE id=?", linkIdentity(marker), id)
		removed := false
		defer func() {
			if !removed {
				s.purgeHistory(v, id)
			}
		}()
		removeEmpty(v, p)
		removed = true
	} else {
		renameNew(v, p, dst)
	}
	s.finishDelete(v, p, id)
	s.emitEvent(v, actor, "delete", p, "")
	return id
}

func (s *Server) abortVersion(v volume, job string) {
	for _, id := range s.textColumn("SELECT id FROM retained WHERE state='copying' AND job=?", job) {
		s.purgeHistory(v, id)
	}
}

// Never hard-link the previous version. External in-place edits to another
// link must not silently rewrite it. Prefer a copy-on-write filesystem clone.
func (s *Server) retainVersion(ctx context.Context, v volume, p string, st fs.FileInfo, actor, job string) {
	s.abortVersion(v, job)
	require(st.Mode().IsRegular(), 409, "Cannot replace a folder")
	src, e := v.Root.Open(p)
	check(e)
	defer src.Close()
	opened, e := src.Stat()
	check(e)
	require(linkIdentity(opened) == linkIdentity(st), 409, "File changed")
	id := s.planHistory(v, p, actor, "version", "copying", job, st, st.Size())
	dst := vault(id)
	ready := false
	defer func() {
		if !ready {
			s.purgeHistory(v, id)
		}
	}()
	if !clonePart(v, src, dst) {
		f, e := v.Root.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		check(e)
		defer f.Close()
		for left := st.Size(); left > 0; {
			check(ctx.Err())
			n, e := io.CopyN(f, src, min(left, 4<<20))
			check(e)
			left -= n
		}
		check(f.Sync())
		check(f.Close())
	}
	check(v.Root.Chtimes(dst, st.ModTime(), st.ModTime()))
	snapshot, e := v.Root.Lstat(dst)
	check(e)
	require(snapshot.Size() == st.Size() && linkIdentity(st) == linkIdentity(v.inspect(p, false)), 409, "File changed during replacement")
	run(s.db, "UPDATE retained SET stamp=? WHERE id=?", linkIdentity(snapshot), id)
	ready = true
}

func (s *Server) purgeHistory(v volume, id string) {
	s.invalidateUsage(v.ID)
	run(s.db, "UPDATE retained SET state='purging' WHERE id=?", id)
	check(v.Root.RemoveAll(vault(id)))
	run(s.db, "DELETE FROM retained WHERE id=?", id)
}

func (s *Server) finishRestore(v volume, id, dst string) {
	s.invalidateUsage(v.ID)
	s.tx(func(t *sql.Tx) {
		run(t, "DELETE FROM files WHERE vid=? AND (path=? OR instr(path,?||'/')=1)", v.ID, dst, dst)
		run(t, `INSERT INTO files SELECT lower(hex(randomblob(24))),?,?||suffix FROM retained_owners WHERE id=?`, v.ID, dst, id)
		run(t, `INSERT INTO ownership SELECT f.id,o.uid,o.size FROM retained_owners o JOIN files f ON f.vid=? AND f.path=?||o.suffix WHERE o.id=?`, v.ID, dst, id)
		run(t, "DELETE FROM retained WHERE id=?", id)
	})
	s.refreshIndex(v.ID)
}

func (s *Server) restoreHistory(ctx context.Context, v volume, id, p string, dir bool, identity string) string {
	src := vault(id)
	st, e := v.Root.Lstat(src)
	check(e)
	require(st.IsDir() == dir && linkIdentity(st) == identity, 409, "Retained item changed on disk")
	if dir {
		v.checkTree(ctx, p, List|Read|Write, false)
	}
	dst := p
	v.required = List | Read | Write
	require(v.inspect(parent(p), false).IsDir(), 409, "Restore the parent folder first")
	for n := 1; v.inspect(dst, true) != nil; n++ {
		require(!dir, 409, "A folder with this name already exists. Rename it before restoring.")
		ext := path.Ext(p)
		dst = fmt.Sprintf("%s (restored %d)%s", strings.TrimSuffix(p, ext), n, ext)
	}
	run(s.db, "UPDATE retained SET dest=?,state='restoring' WHERE id=?", dst, id)
	moved := false
	defer func() {
		if !moved {
			run(s.db, "UPDATE retained SET state='stored',dest='' WHERE id=?", id)
		}
	}()
	renameNew(v, src, dst)
	moved = true
	s.finishRestore(v, id, dst)
	return dst
}

// Interrupted filesystem changes are resolved by the unique vault name and
// recorded identity. Never remove an unrelated object at the original path.
func (s *Server) sweepHistory() {
	for _, id := range s.textColumn("SELECT id FROM retained WHERE state<>'stored' OR expires<=?", now()) {
		s.maintain("history", func() {
			var vid, uid, state, p, identity, job, dest string
			var expiry int64
			err := s.db.QueryRow(`SELECT vid,coalesce((SELECT uid FROM homes WHERE vid=h.vid),''),state,path,stamp,job,dest,expires FROM retained h WHERE id=?`, id).Scan(&vid, &uid, &state, &p, &identity, &job, &dest, &expiry)
			if err == sql.ErrNoRows {
				return
			}
			check(err)
			admin := user{Admin: true}
			if uid != "" {
				admin.home = s.openHome(uid)
				if admin.home == nil {
					return
				}
				defer admin.home.Root.Close()
			}
			v := s.access(admin, vid, All)
			switch state {
			case "copying":
				// A publication crash is resolved by recoverOne, which either records
				// this snapshot with the new file or discards the unused copy.
				if !s.exists("SELECT 1 FROM uploads WHERE id=? AND state='publishing'", job) {
					s.discardUnpublished(v, job)
				}
			case "deleting", "emptying":
				st, e := v.Root.Lstat(vault(id))
				if errors.Is(e, fs.ErrNotExist) {
					run(s.db, "DELETE FROM retained WHERE id=?", id)
					return
				}
				check(e)
				if state == "emptying" && v.inspect(p, true) != nil {
					s.purgeHistory(v, id)
					return
				}
				require(linkIdentity(st) == identity, 409, "History identity changed")
				s.finishDelete(v, p, id)
				s.refreshIndex(v.ID)
			case "restoring":
				if _, e := v.Root.Lstat(vault(id)); e == nil {
					run(s.db, "UPDATE retained SET state='stored',dest='' WHERE id=?", id)
				} else if errors.Is(e, fs.ErrNotExist) {
					if st := v.inspect(dest, true); st != nil && linkIdentity(st) == identity {
						s.finishRestore(v, id, dest)
					}
				}
			case "stored", "purging":
				if state == "purging" || expiry <= now() {
					s.purgeHistory(v, id)
				}
			}
		})
	}
}

func historyAccess(v volume, u user, actor, p string, need int) bool {
	return (actor == u.ID || v.Personal || u.Admin) && v.permits(p, List|Read|need)
}

func (s *Server) historyRoutes() {
	s.favouriteRoutes()
	s.storageRoute("GET /api/v1/history", func(w http.ResponseWriter, r *http.Request, u user) {
		q := r.URL.Query()
		v := s.access(u, q.Get("volume"), List|Read)
		before, _ := strconv.ParseInt(q.Get("before"), 10, 64)
		p := q.Get("path")
		valid(p)
		kind := q.Get("kind")
		require(kind == "" || kind == "trash" || kind == "version", 400, "Unknown history filter")
		rows := s.rows(`SELECT h.rowid AS cursor,h.id,h.path,h.kind,h.dir,h.size,h.created,h.expires,h.actor,coalesce(u.name,'') AS name
  FROM retained h LEFT JOIN users u ON u.id=h.actor WHERE h.vid=? AND h.state='stored' AND h.expires>? AND (? OR h.actor=?)
  AND (?='' OR h.path=?) AND (?='' OR h.kind=?) AND instr(lower(h.path),lower(?))>0 AND (?=0 OR h.rowid<?) ORDER BY h.rowid DESC LIMIT 101`, v.ID, now(), u.Admin || v.Personal, u.ID, p, p, kind, kind, q.Get("q"), before, before)
		out := []object{}
		var next any
		if len(rows) > 100 {
			next = rows[99]["cursor"]
			rows = rows[:100]
		}
		for _, row := range rows {
			target := row["path"].(string)
			if !historyAccess(v, u, row["actor"].(string), target, 0) {
				continue
			}
			row["restore"] = v.permits(target, Write)
			row["purge"] = v.permits(target, Delete)
			row["guest"] = row["actor"] == ""
			delete(row, "actor")
			delete(row, "cursor")
			out = append(out, row)
		}
		respond(w, object{"items": out, "before": next})
	})
	s.storageRoute("POST /api/v1/history/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct{ Op string }
		decode(r, &in)
		respond(w, s.changeHistory(r, u, r.PathValue("id"), in.Op))
	})
	s.storageRoute("POST /api/v1/history/restore", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct{ IDs []string }
		decode(r, &in)
		require(len(in.IDs) > 0 && len(in.IDs) <= 500, 400, "Select up to 500 items to restore")
		seen := map[string]bool{}
		for _, id := range in.IDs {
			require(id != "" && !seen[id], 400, "Duplicate or empty entry")
			seen[id] = true
		}
		results := []object{}
		for _, id := range in.IDs {
			check(r.Context().Err())
			entry := object{"id": id}
			func() {
				defer func() {
					if e := recover(); e != nil {
						f := asFault(e)
						entry["error"] = f.Message
						entry["status"] = f.Code
					}
				}()
				entry["path"] = s.changeHistory(r, u, id, "restore").(object)["path"]
			}()
			results = append(results, entry)
		}
		respond(w, results)
	})
}
func (s *Server) changeHistory(r *http.Request, u user, id, op string) any {

	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.current(r)
	require(current.ID == u.ID, 401, "Session expired")
	current.home = u.home
	var vid, actor, p, identity string
	var dir bool
	check(s.db.QueryRow("SELECT vid,actor,path,dir,stamp FROM retained WHERE id=? AND state='stored' AND expires>?", id, now()).Scan(&vid, &actor, &p, &dir, &identity))
	v := s.access(current, vid, List|Read)
	need := Write
	if op == "purge" {
		need = Delete
	}
	require(historyAccess(v, current, actor, p, need), 403, "History unavailable")
	if op == "purge" {
		if dir {
			v.checkTree(r.Context(), p, List|Read|Delete, false)
		}
		s.purgeHistory(v, id)
		s.auditFile(v, u.ID, "purge", p, "")
		return true
	}
	require(op == "restore", 400, "Choose restore or purge")
	dst := s.restoreHistory(r.Context(), v, id, p, dir, identity)
	s.emitEvent(v, current.ID, "restore", p, dst)
	return object{"path": dst}
}
