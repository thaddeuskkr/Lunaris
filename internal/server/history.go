package server

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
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
			run(t, `INSERT INTO retained_owners SELECT ?3,substr(f.path,length(?2)+1),o.uid,o.size
   FROM files f JOIN ownership o ON o.fid=f.id WHERE `+fileTree, v.ID, p, id)
		}
	})
	return id
}

func (s *Server) finishDelete(v volume, p, id string) {
	s.invalidateUsage(v.ID)
	var snapshot string
	if id != "" {
		snapshot = s.installTrashSnapshots(v, id)
	}
	s.tx(func(t *sql.Tx) {
		if id != "" {
			run(t, "UPDATE retained SET state='stored',stamp=coalesce(nullif(?,''),stamp) WHERE id=?", snapshot, id)
			run(t, "DELETE FROM trash_snapshots WHERE id=?", id)
		}
		retireSource(t, v.ID, p)
	})
}

func retireSource(t *sql.Tx, vid, p string) {
	deleteFileTree(t, vid, p)
	run(t, "UPDATE uploads SET state='removed' WHERE "+completedTree, vid, p)
}

func removeEmpty(v volume, p string) {
	err := v.Root.Remove(p)
	require(!errors.Is(err, syscall.ENOTEMPTY) && !errors.Is(err, syscall.EEXIST), 409, "Folder is no longer empty")
	check(err)
}

// rootsMu and mu held. Rename on the source filesystem, never fall back to
// permanent deletion if the drive cannot store an item.
func (s *Server) deleteItem(ctx context.Context, v volume, p, actor string, st fs.FileInfo, emptyOnly bool) string {
	s.guardDAV(v, p, st.IsDir())
	s.guardPaths(ctx, v, p)
	if v.Retention == 0 {
		fileWork(ctx).beginPublish(ctx)
		if emptyOnly {
			removeEmpty(v, p)
		} else {
			var err error
			remove := func() { err = v.Root.RemoveAll(p) }
			if j := fileWork(ctx); j != nil && st.IsDir() {
				// This is the irreversible step. Keep the subtree exclusively
				// claimed until both removal and metadata cleanup complete.
				j.phase("finalizing")
				check(ctx.Err())
				j.unlocked(remove)
			} else {
				remove()
			}
			if err != nil {
				// Recursive deletion may have already removed some entries.
				s.invalidateFolderSizes(v.ID, p)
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
		size = 0
	}
	require(os.SameFile(st, v.inspect(p, false)), 409, "Item changed")
	id := s.planHistory(v, p, actor, "trash", "deleting", "", st, size)
	dst := vault(id)
	if emptyOnly && st.IsDir() {
		// Remove, unlike a rename, atomically verifies emptiness for sync clients.
		check(v.Root.Mkdir(dst, 0700))
		marker := checked(v.Root.Lstat(dst))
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
		moved := false
		defer func() {
			if !moved {
				s.abortTrash(v, id)
			}
		}()
		s.stageSnapshot(ctx, id, func() { s.stageTrash(ctx, v, id, p, st) })
		fileWork(ctx).beginPublish(ctx)
		renameNew(v, p, dst)
		moved = true
	}
	s.finishDelete(v, p, id)
	s.emitEvent(v, actor, "delete", p, "")
	return id
}

// Maintenance must not recover a live history journal while the worker
// copies a previous version or snapshots hard links outside the lock.
func (s *Server) stageSnapshot(ctx context.Context, id string, fn func()) {
	if j := fileWork(ctx); j != nil {
		s.pinSnapshot(id)
		defer delete(s.tasks.snapshots, id)
		if j.published == "" {
			j.phase("snapshot")
		}
		j.stage(ctx, fn)
	} else {
		fn()
	}
}

func (s *Server) pinSnapshot(id string) {
	if s.tasks.snapshots == nil {
		s.tasks.snapshots = map[string]bool{}
	}
	s.tasks.snapshots[id] = true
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
	id := s.planHistory(v, p, actor, "version", "copying", job, st, st.Size())
	dst := vault(id)
	ready := false
	defer func() {
		if !ready {
			s.purgeHistory(v, id)
		}
	}()
	var snapshot string
	s.stageSnapshot(ctx, id, func() { snapshot = snapshotFile(ctx, v, p, dst, st) })
	run(s.db, "UPDATE retained SET stamp=? WHERE id=?", snapshot, id)
	ready = true
}

func (s *Server) purgeHistory(v volume, id string) {
	s.purgeRetained(v, id, nil)
}

func (s *Server) purgeRetained(v volume, id string, j *work) {
	s.invalidateUsage(v.ID)
	run(s.db, "UPDATE retained SET state='purging',job=? WHERE id=?", historyJobID(j), id)
	remove := func() { check(v.Root.RemoveAll(vault(id))) }
	if j == nil {
		remove()
	} else {
		// The irreversible decision is journalled. Keep the sweep away from
		// this vault while removing a potentially large tree without Server.mu.
		s.pinSnapshot(id)
		defer delete(s.tasks.snapshots, id)
		j.unlocked(remove)
	}
	s.tx(func(t *sql.Tx) { finishRetained(t, id, j) })
}

func historyJobID(j *work) string {
	if j != nil {
		return j.id
	}
	return ""
}

func finishRetained(t *sql.Tx, id string, j *work) {
	run(t, "DELETE FROM retained WHERE id=?", id)
	if j != nil {
		// A retry must never revisit a published item, including when an
		// earlier sibling failed. Save progress with the metadata change.
		require(rowsAffected(run(t, "DELETE FROM history_job_items WHERE job=? AND id=?", j.id, id)) == 1, 409, "History job no longer owns this copy")
		run(t, "UPDATE background_jobs SET done=done+1,updated=? WHERE id=?", now(), j.id)
	}
}

func (s *Server) finishRestore(v volume, id, dst string, j *work) {
	s.invalidateUsage(v.ID)
	s.tx(func(t *sql.Tx) {
		deleteFileTree(t, v.ID, dst)
		run(t, `INSERT INTO files SELECT lower(hex(randomblob(24))),?,?||suffix FROM retained_owners WHERE id=?`, v.ID, dst, id)
		run(t, `INSERT INTO ownership SELECT f.id,o.uid,o.size FROM retained_owners o JOIN files f ON f.vid=? AND f.path=?||o.suffix WHERE o.id=?`, v.ID, dst, id)
		finishRetained(t, id, j)
	})
	s.refreshIndex(v.ID)
}

func (s *Server) restoreHistory(ctx context.Context, v volume, id, p string, dir bool, identity string) string {
	src := vault(id)
	st := checked(v.Root.Lstat(src))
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
	s.guardPaths(ctx, v, dst)
	j, _ := ctx.Value(progressKey{}).(*work)
	run(s.db, "UPDATE retained SET dest=?,state='restoring',job=? WHERE id=?", dst, historyJobID(j), id)
	moved := false
	defer func() {
		if !moved {
			run(s.db, "UPDATE retained SET state='stored',dest='',job='' WHERE id=?", id)
		}
	}()
	renameNew(v, src, dst)
	moved = true
	s.finishRestore(v, id, dst, j)
	return dst
}

// Interrupted filesystem changes are resolved by the unique vault name and
// recorded identity. Never remove an unrelated object at the original path.
func (s *Server) sweepHistory() {
	for _, id := range s.textColumn("SELECT id FROM retained WHERE state<>'stored' OR expires<=?", now()) {
		s.maintain("history", func() {
			if s.tasks.snapshots[id] {
				return
			}
			var vid, uid, state, p, identity, job, dest string
			var expiry int64
			if !scanOptional(s.db.QueryRow(`SELECT vid,coalesce((SELECT uid FROM homes WHERE vid=h.vid),''),state,path,stamp,job,dest,expires FROM retained h WHERE id=?`, id), &vid, &uid, &state, &p, &identity, &job, &dest, &expiry) {
				return
			}
			if s.tasks.snapshots[job] {
				return
			}
			// Only the owning worker can reconcile an interrupted history item
			// and its progress together. In particular, never race a restart
			// or continue a cancelled purge here with administrator access.
			if job != "" && (state == "restoring" || state == "purging") &&
				s.exists("SELECT 1 FROM history_job_items WHERE job=? AND id=?", job, id) {
				return
			}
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
					s.abortTrash(v, id)
					return
				}
				check(e)
				if state == "emptying" && v.inspect(p, true) != nil {
					s.purgeHistory(v, id)
					return
				}
				require(linkIdentity(st) == identity || s.exists("SELECT 1 FROM trash_snapshots WHERE id=? AND suffix=''", id), 409, "History identity changed")
				s.finishDelete(v, p, id)
				s.invalidateFolderSizes(v.ID, p)
				s.refreshIndex(v.ID)
			case "restoring":
				if _, e := v.Root.Lstat(vault(id)); e == nil {
					run(s.db, "UPDATE retained SET state='stored',dest='',job='' WHERE id=?", id)
				} else if errors.Is(e, fs.ErrNotExist) {
					if st := v.inspect(dest, true); st != nil && linkIdentity(st) == identity {
						s.finishRestore(v, id, dest, nil)
						s.invalidateFolderSizes(v.ID, dest)
					}
				}
			case "stored", "purging":
				if state == "purging" || expiry <= now() {
					if state == "purging" && job != "" {
						st, e := v.Root.Lstat(vault(id))
						if !errors.Is(e, fs.ErrNotExist) {
							check(e)
							require(linkIdentity(st) == identity, 409, "Retained item changed on disk")
							if expiry > now() {
								return // dismissed or expired job, leave its contents alone
							}
						}
					}
					s.purgeHistory(v, id)
				}
			}
		})
	}
}

func historyRights(v volume, u user, actor, p string) int {
	if actor != u.ID && !v.Personal && !u.Admin {
		return 0
	}
	rights := v.rightsAt(p)
	if rights&(List|Read) != List|Read {
		return 0
	}
	return rights
}

func historyAccess(v volume, u user, actor, p string, need int) bool {
	rights := historyRights(v, u, actor, p)
	return rights != 0 && rights&need == need
}

// Listing, Select all and unselected Restore all must resolve the same scope.
const historyFilter = `h.vid=? AND h.state='stored' AND h.expires>? AND (? OR h.actor=?)
  AND (?='' OR h.path=?) AND (?='' OR h.kind=?) AND instr(lower(h.path),lower(?))>0`

func historyArgs(u user, v volume, p, kind, query string) []any {
	valid(p)
	require(kind == "" || kind == "trash" || kind == "version", 400, "Unknown history filter")
	return []any{v.ID, now(), u.Admin || v.Personal, u.ID, p, p, kind, kind, query}
}

func (s *Server) historyRoutes() {
	s.favouriteRoutes()
	s.historyJobRoutes()
	s.storageRoute("GET /api/v1/history", func(w http.ResponseWriter, r *http.Request, u user) {
		q := r.URL.Query()
		v := s.access(u, q.Get("volume"), List|Read)
		before, _ := strconv.ParseInt(q.Get("before"), 10, 64)
		args := historyArgs(u, v, q.Get("path"), q.Get("kind"), q.Get("q"))
		rows := s.rows(`SELECT h.rowid AS cursor,h.id,h.path,h.kind,h.dir,h.size,h.created,h.expires,h.actor,coalesce(u.name,'') AS name
  FROM retained h LEFT JOIN users u ON u.id=h.actor WHERE `+historyFilter+`
  AND (?=0 OR h.rowid<?) ORDER BY h.rowid DESC LIMIT 101`, append(args, before, before)...)
		out := []object{}
		var next any
		if len(rows) > 100 {
			next = rows[99]["cursor"]
			rows = rows[:100]
		}
		for _, row := range rows {
			rights := historyRights(v, u, row["actor"].(string), row["path"].(string))
			if rights == 0 {
				continue
			}
			row["restore"] = rights&Write != 0
			row["purge"] = rights&Delete != 0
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
	for _, op := range []string{"restore", "purge"} {
		s.storageRoute("POST /api/v1/history/"+op, func(w http.ResponseWriter, r *http.Request, u user) {
			var in struct{ IDs []string }
			decode(r, &in)
			require(len(in.IDs) > 0 && len(in.IDs) <= 500, 400, "Select 1–500 history items")
			seen := make(map[string]bool, len(in.IDs))
			for _, id := range in.IDs {
				require(id != "" && !seen[id], 400, "Duplicate or empty entry")
				seen[id] = true
			}
			results := make([]object, 0, len(in.IDs))
			for _, id := range in.IDs {
				check(r.Context().Err())
				entry := object{"id": id}
				func() {
					defer func() {
						if e := recover(); e != nil {
							f := asFault(e)
							if f.Code >= 500 {
								s.Logger().Error("History item failed", "action", op, "actor", logID(u.ID), "reason", logReason(e))
							}
							entry["error"] = f.Message
							entry["status"] = f.Code
						}
					}()
					result := s.changeHistory(r, u, id, op)
					if op == "restore" {
						entry["path"] = result.(object)["path"]
					} else {
						entry["purged"] = result
					}
				}()
				results = append(results, entry)
			}
			respond(w, results)
		})
	}
}
func (s *Server) changeHistory(r *http.Request, u user, id, op string) any {
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.revalidate(r, u)
	return s.applyHistory(r.Context(), current, id, op, "")
}

// Caller holds Server.mu and has refreshed the user's identity.
func (s *Server) applyHistory(ctx context.Context, current user, id, op, drive string) any {
	j, _ := ctx.Value(progressKey{}).(*work)
	var vid, actor, p, identity, state, dest string
	var expires int64
	var dir bool
	check(s.db.QueryRow(`SELECT vid,actor,path,dir,stamp,state,dest,expires FROM retained WHERE id=? AND
 ((state='stored' AND expires>?) OR (job<>'' AND job=? AND state IN ('restoring','purging')))`,
		id, now(), historyJobID(j)).Scan(&vid, &actor, &p, &dir, &identity, &state, &dest, &expires))
	require(drive == "" || drive == vid, 404, "Not found")
	v := s.access(current, vid, List|Read)
	need := Write
	if op == "purge" {
		need = Delete
	}
	require(historyAccess(v, current, actor, p, need), 403, "History unavailable")
	if op == "purge" {
		require(state != "restoring", 409, "A restore is in progress")
		if dir {
			v.checkTree(ctx, p, List|Read|Delete, false)
		}
		st, err := v.Root.Lstat(vault(id))
		if state == "purging" && errors.Is(err, fs.ErrNotExist) {
			// This exact job journalled the removal before the crash.
			s.tx(func(t *sql.Tx) { finishRetained(t, id, j) })
			s.invalidateUsage(v.ID)
		} else {
			check(err)
			require(st.IsDir() == dir && linkIdentity(st) == identity, 409, "Retained item changed on disk")
			s.purgeRetained(v, id, j)
		}
		s.auditFile(v, current.ID, "purge", p, "")
		return true
	}
	require(op == "restore", 400, "Choose restore or purge")
	require(state != "purging", 409, "A deletion is in progress")
	if state == "restoring" {
		// The rename may already have committed. Never choose a new name
		// for that case or trust a different object at the recorded path.
		v.required = List | Read | Write
		valid(dest)
		require(dest != "" && parent(dest) == parent(p), 409, "Invalid restore destination")
		if dir {
			v.checkTree(ctx, p, List|Read|Write, false)
		}
		dst := v.inspect(dest, true)
		src, err := v.Root.Lstat(vault(id))
		s.guardPaths(ctx, v, dest)
		if errors.Is(err, fs.ErrNotExist) {
			require(dst != nil && dst.IsDir() == dir && linkIdentity(dst) == identity, 409, "Restored item changed. Check the destination.")
		} else {
			check(err)
			require(expires > now(), 409, "Retained item expired")
			require(dst == nil, 409, "Restore destination changed. Check both copies.")
			require(src.IsDir() == dir && linkIdentity(src) == identity, 409, "Retained item changed on disk")
			require(v.inspect(parent(dest), false).IsDir(), 409, "Restore the parent folder first")
			renameNew(v, vault(id), dest)
		}
		s.finishRestore(v, id, dest, j)
		s.invalidateFolderSizes(v.ID, dest)
		s.emitEvent(v, current.ID, "restore", p, dest)
		return object{"path": dest}
	}
	dst := s.restoreHistory(ctx, v, id, p, dir, identity)
	s.emitEvent(v, current.ID, "restore", p, dst)
	return object{"path": dst}
}
