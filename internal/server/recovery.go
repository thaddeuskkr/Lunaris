package server

import (
	"context"
	"database/sql"
	"io/fs"
	"path"
)

func copyStage(id string) string { return stage + "-copy-" + id }

// Only delete staging names allocated by this installation. Never guess
// ownership from a filename prefix, even under the reserved namespace.
func (s *Server) dropCopyStage(v volume, id string) {
	if err := v.Root.RemoveAll(copyStage(id)); err != nil {
		s.Logger().Error("Copy cleanup failed", "copy", logID(id), "reason", logReason(err))
		return
	}
	run(s.db, "DELETE FROM copy_stages WHERE id=?", id)
}

func syncParents(v volume, src, dst string) {
	for _, p := range []string{path.Dir(dst), path.Dir(src)} {
		dir, err := v.Root.Open(p)
		check(err)
		err = dir.Sync()
		dir.Close()
		check(err)
		if path.Dir(src) == path.Dir(dst) {
			break
		}
	}
}

// Persist intent before the filesystem rename. Its removal and all file ID,
// ownership and version changes share a transaction. A rollback leaves
// the intent intact even if the rename itself already succeeded.
func recordReplacement(db executor, v volume, r *replacement, src, dst string, incoming fs.FileInfo, uid string, moving bool) {
	run(db, `INSERT INTO replacements(id,vid,src,dst,previous,incoming,actor,moving)
 VALUES(?,?,?,?,?,?,?,?)`, r.job, v.ID, src, dst, r.identity, linkIdentity(incoming), uid, moving)
}

func finishReplacement(t *sql.Tx, vid, dst, id string) {
	run(t, "UPDATE uploads SET state='removed' WHERE vid=? AND state='done' AND target=?", vid, dst)
	run(t, "UPDATE retained SET state='stored',job='' WHERE state='copying' AND job=?", id)
	run(t, "DELETE FROM replacements WHERE id=?", id)
}

func (s *Server) discardUnpublished(v volume, job string) {
	if !s.exists("SELECT 1 FROM replacements WHERE id=?", job) {
		s.abortVersion(v, job)
	}
}

func (s *Server) resolveReplacement(v volume, id string) {
	var src, dst, previous, incoming, uid string
	var move bool
	var source string
	if !scanOptional(s.db.QueryRow(`SELECT src,dst,previous,incoming,actor,moving,coalesce(d.source,'')
 FROM replacements LEFT JOIN drive_renames d USING(id) WHERE id=? AND vid=?`, id, v.ID), &src, &dst, &previous, &incoming, &uid, &move, &source) {
		return
	}
	s.invalidateUsage(v.ID)
	st := v.inspect(dst, true)
	if st != nil && linkIdentity(st) == previous {
		// The original still exists. The rename never published.
		s.abortVersion(v, id)
		run(s.db, "DELETE FROM replacements WHERE id=?", id)
		return
	}
	if source != "" && st != nil && linkIdentity(st) == incoming {
		// A cross-drive rename published before SQLite committed. Repair
		// metadata only. Never replay the move or delete a recreated source.
		admin := user{Admin: true}
		for _, owner := range s.textColumn("SELECT uid FROM homes WHERE vid=?", source) {
			admin.home = s.openHome(owner)
			if admin.home == nil {
				return
			}
			defer admin.home.Root.Close()
		}
		from := s.access(admin, source, All)
		missing := from.inspect(src, true) == nil
		s.tx(func(t *sql.Tx) {
			if missing {
				retireSource(t, source, src)
			}
			recordDestination(context.Background(), t, v, dst, uid, v, dst, st)
			finishReplacement(t, v.ID, dst, id)
		})
		s.invalidateUsage(source)
		s.invalidateFolderSizes(source, src)
		s.invalidateFolderSizes(v.ID, dst)
		s.refreshIndex(source)
		s.refreshIndex(v.ID)
		return
	}
	s.tx(func(t *sql.Tx) {
		if st != nil && linkIdentity(st) == incoming {
			finishReplacement(t, v.ID, dst, id)
			if move && v.inspect(src, true) == nil {
				moveMetadata(t, v.ID, src, dst)
			} else if !move {
				run(t, "DELETE FROM files WHERE vid=? AND path=?", v.ID, dst)
				if !v.Personal {
					attribute(t, v.ID, dst, uid, st.Size())
				}
			}
		} else {
			// External changes or an inode-changing remount. Do not reassign
			// any IDs to the unknown destination. Keep the old version.
			run(t, "UPDATE retained SET state='stored',job='' WHERE state='copying' AND job=?", id)
			run(t, "DELETE FROM replacements WHERE id=?", id)
		}
	})
	s.invalidateFolderSizes(v.ID, dst)
	if move {
		s.invalidateFolderSizes(v.ID, src)
	}
	s.refreshIndex(v.ID)
}

// Serialize with all copies and moves, including the decision to clean up.
// A missing mount or busy database leaves its journal for the next pass.
func (s *Server) recoverFileChanges() {
	if s.settings.Load().Revision == 0 {
		return
	}
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.rows(`SELECT j.id,j.vid,j.mut,coalesce(h.uid,'') uid FROM
 (SELECT id,vid,1 mut FROM replacements UNION ALL SELECT id,vid,0 FROM copy_stages) j
 LEFT JOIN homes h ON h.vid=j.vid`) {
		func() {
			defer func() {
				if e := recover(); e != nil {
					s.Logger().Error("File recovery failed", "reason", logReason(e))
				}
			}()
			admin := user{Admin: true}
			if uid := r["uid"].(string); uid != "" {
				admin.home = s.openHome(uid)
				if admin.home == nil {
					return
				}
				defer admin.home.Root.Close()
			}
			v := s.access(admin, r["vid"].(string), All)
			id := r["id"].(string)
			if r["mut"].(int64) == 1 {
				s.resolveReplacement(v, id)
			} else {
				s.dropCopyStage(v, id)
			}
		}()
	}
}
