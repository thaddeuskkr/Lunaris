package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

// One change moves either an account or every account using the default.
// All copies must verify before any location is committed. Only the selected
// homes are offline during the copy. Keep open descriptors bounded per move.
type homeChange struct {
	s         *Server
	uid       string
	custom    bool
	dest      privateBase
	affected  map[string]bool
	moves     []homeMove
	committed bool
	unlock    func()
}

type homeMove struct {
	uid, vid, source, staged string
	original, copy           fs.FileInfo
	changes                  []identityChange
}

func (s *Server) prepareHomeChange(uid string, create bool, path string, expected, expectedDefault *string, count *int, confirm bool) *homeChange {
	require(s.rootsMu.TryLock(), 409, "Storage is busy. Try again after current file requests finish.")
	c := &homeChange{s: s, uid: uid, custom: uid != "" && path != "", affected: map[string]bool{}, unlock: s.rootsMu.Unlock}
	ok := false
	defer func() {
		if !ok {
			c.close()
		}
	}()
	require(s.moving.Load() == nil, 409, "Private storage is being moved.")
	// Serialize the reviewed set with account removal and initial sign-in.
	func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		old := s.personalBase()
		var vid string
		if uid == "" {
			require(expected != nil && *expected == old, 409, "The default location changed. Reload Volumes and review the new path.")
		} else if !create {
			check(s.db.QueryRow(`SELECT coalesce(b.base,''),coalesce(h.vid,'') FROM users u
              LEFT JOIN home_locations b ON b.uid=u.id LEFT JOIN homes h ON h.uid=u.id WHERE u.id=?`, uid).Scan(&old, &vid))
			require(expected != nil && *expected == old, 409, "Private storage changed. Reopen this account and review its location.")
			if vid != "" && path == "" {
				path = s.personalBase()
				require(path != "" && expectedDefault != nil && *expectedDefault == path, 409, "The default location changed. Reopen this account and review the new path.")
			}
		}
		if uid != "" && path == "" {
			return
		}
		c.dest = s.prepareBase(path, s.locations(""))
		if c.dest.root.Name() == old {
			return
		}
		if uid == "" {
			for _, row := range s.rows(`SELECT h.uid,h.vid FROM homes h JOIN users u ON u.id=h.uid
                JOIN home_locations b ON h.uid=b.uid WHERE b.custom=0 ORDER BY h.uid`) {
				c.moves = append(c.moves, homeMove{uid: row["uid"].(string), vid: row["vid"].(string)})
			}
			require(count != nil && *count == len(c.moves), 409, "The accounts using this location changed. Reload Volumes and review the move.")
		} else if vid != "" {
			c.moves = []homeMove{{uid: uid, vid: vid}}
		}
		if len(c.moves) == 0 {
			return
		}
		require(confirm, 409, "Confirm moving the existing private files")
		for _, m := range c.moves {
			c.affected[m.uid] = true
		}
		s.moving.Store(c)
	}()
	if len(c.moves) > 0 {
		// The exclusive lock drained all storage requests. The guard above
		// keeps affected drives and root changes blocked during the handoff.
		s.rootsMu.Unlock()
		s.rootsMu.RLock()
		c.unlock = s.rootsMu.RUnlock
	}
	ok = true
	return c
}

func (m *homeMove) checkTransfers(s *Server) {
	require(!s.exists(`SELECT 1 FROM uploads WHERE vid=?1 AND state IN ('active','publishing','abandoned','guest')
          UNION ALL SELECT 1 FROM retained WHERE vid=?1 AND state<>'stored'
          UNION ALL SELECT 1 FROM replacements WHERE vid=?1
          UNION ALL SELECT 1 FROM copy_stages WHERE vid=?1 LIMIT 1`, m.vid), 409, "Finish or cancel pending transfers on the affected drives and let recovery finish before moving private files.")
}

func (m *homeMove) open(s *Server) *os.Root {
	home := s.storedHome(m.uid)
	require(home != nil, 409, "Reconnect the original private storage before moving files.")
	if home.ID != m.vid {
		home.Root.Close()
		fail(409, "Private drive changed")
	}
	return home.Root
}

func (m *homeMove) stage(ctx context.Context, j *work, dest privateBase) {
	s, root := j.s, dest.root
	src := m.open(s)
	defer src.Close()
	m.source = src.Name()
	_, err := root.Lstat(filepath.Join(personalDir, m.vid))
	require(errors.Is(err, fs.ErrNotExist), 409, "A directory already exists for this drive at the destination. Choose another location.")
	tmp := filepath.Join(personalDir, copyStage(token()))
	check(root.Mkdir(tmp, 0700))
	m.staged = tmp
	m.copy, err = root.Lstat(tmp)
	check(err)
	// Journal the exact directory before adding any user data. A process
	// exit during the final renames can leave it under either name.
	run(s.db, "INSERT INTO home_copies(vid,base,marker,stage,identity) VALUES(?,?,?,?,?)", m.vid, root.Name(), dest.marker, tmp, linkIdentity(m.copy))
	dst, err := root.OpenRoot(tmp)
	check(err)
	defer dst.Close()
	j.home.Phase = "copying"
	copyHome(ctx, j, src, dst, ".", make(map[string]string))
	j.home.Phase = "verifying"
	if j.total == 1 {
		j.progress()
	}
	// Include hidden history and every user file. A browse walk would
	// silently skip reserved names and unsupported filesystem entries.
	fingerprint := func(r *os.Root) string {
		info, e := r.Lstat(".")
		check(e)
		h := sha256.New()
		check(hashTree(ctx, r, ".", info, h, make([]byte, 256<<10)))
		return string(h.Sum(nil))
	}
	require(fingerprint(dst) == fingerprint(src), 409, "Private storage verification failed. The originals are unchanged.")
	m.original, err = src.Lstat(".")
	check(err)
	check(ctx.Err())
	// A stale identity must never become valid because a path was reused.
	for _, row := range s.rows("SELECT * FROM ("+moveTargets+") WHERE vid=?", m.vid) {
		check(ctx.Err())
		p, id, old := row["path"].(string), row["vault"].(string), row["identity"].(string)
		name := dot(p)
		if id != "" {
			name = vault(id)
		}
		before, e := src.Lstat(name)
		if errors.Is(e, fs.ErrNotExist) || errors.Is(e, syscall.ENOTDIR) {
			continue
		}
		check(e)
		if backupIdentity(before, old) != old {
			continue
		}
		after, e := dst.Lstat(name)
		check(e)
		m.changes = append(m.changes, identityChange{m.vid, p, id, old, backupIdentity(after, old)})
	}
}
func copyHome(ctx context.Context, j *work, src, dst *os.Root, p string, links map[string]string) {
	check(ctx.Err())
	info, err := src.Lstat(p)
	check(err)
	require(info.IsDir() || info.Mode().IsRegular(), 409, "Private storage contains a symlink or special file. The original is unchanged.")
	f, err := src.Open(p)
	check(err)
	defer f.Close()
	st, err := f.Stat()
	check(err)
	require(os.SameFile(info, st), 409, "Private files changed during the move")
	if st.IsDir() {
		if p != "." {
			check(dst.Mkdir(p, 0700))
		}
		for {
			names, e := f.Readdirnames(128)
			for _, n := range names {
				copyHome(ctx, j, src, dst, filepath.Join(p, n), links)
			}
			if e == io.EOF {
				break
			}
			check(e)
		}
	} else {
		if st.Sys().(*syscall.Stat_t).Nlink > 1 {
			key := linkIdentity(st)
			if first := links[key]; first != "" {
				check(dst.Link(first, p))
				j.add(int(st.Size()))
				return
			}
			links[key] = p
		}
		out, e := dst.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		check(e)
		defer out.Close()
		_, e = io.CopyN(out, progressReader{ctx, f}, st.Size())
		check(e)
		check(out.Sync())
		check(out.Close())
	}
	after, err := src.Lstat(p)
	check(err)
	require(stamp(after) == stamp(st), 409, "Private files changed during the move")
	check(dst.Chtimes(p, st.ModTime(), st.ModTime()))
	if st.IsDir() {
		dir, e := dst.Open(p)
		check(e)
		defer dir.Close()
		check(dir.Sync())
	}
}

func (c *homeChange) save(t *sql.Tx) {
	if c.uid != "" {
		var exists bool
		check(t.QueryRow("SELECT EXISTS(SELECT 1 FROM users WHERE id=?)", c.uid).Scan(&exists))
		require(exists, 409, "The account was removed.")
	}
	if c.dest.root == nil {
		run(t, "DELETE FROM home_locations WHERE uid=?", c.uid)
		return
	}
	c.dest.save(t, c.uid, c.custom)
	root := c.dest.root
	for i := range c.moves {
		m := &c.moves[i]
		require(sameHome(root, m.staged, m.copy), 409, "Private storage changed during the move")
		name := filepath.Join(personalDir, m.vid)
		renameNew(volume{Root: root}, m.staged, name)
		m.staged = name
		syncParents(volume{Root: root}, name, name)
		run(t, "UPDATE volumes SET location=? WHERE id=?", filepath.Join(root.Name(), name), m.vid)
		run(t, "DELETE FROM home_copies WHERE vid=?", m.vid)
		if c.uid == "" {
			run(t, "UPDATE home_locations SET base=? WHERE uid=?", root.Name(), m.uid)
		}
		for _, change := range m.changes {
			change.apply(t)
		}
		run(t, "DELETE FROM file_index WHERE vid=?", m.vid)
		run(t, "UPDATE index_status SET scanned=0,rootstamp='' WHERE vid=?", m.vid)
	}
}

func sameHome(root *os.Root, name string, expected fs.FileInfo) bool {
	st, e := root.Lstat(name)
	return e == nil && expected != nil && st.IsDir() && os.SameFile(st, expected)
}

func (c *homeChange) commit() {
	c.committed = true
	for _, m := range c.moves {
		c.s.invalidateUsage(m.vid)
	}
}

func (c *homeChange) close() {
	defer c.unlock()
	if c.dest.root != nil {
		defer c.dest.root.Close()
	}
	defer c.s.moving.CompareAndSwap(c, nil)
	for _, m := range c.moves {
		if m.staged == "" {
			continue
		}
		if !c.committed {
			if sameHome(c.dest.root, m.staged, m.copy) && c.dest.root.RemoveAll(m.staged) == nil {
				_, _ = c.s.db.Exec("DELETE FROM home_copies WHERE vid=? AND identity=?", m.vid, linkIdentity(m.copy))
			}
			continue
		}
		if !m.retire(c.dest) {
			c.s.Logger().Warn("Private storage moved. Check the original directory before removing it.", "volume", logID(m.vid))
		}
	}
	if c.committed && len(c.moves) > 0 {
		c.s.moving.CompareAndSwap(c, nil)
		for _, m := range c.moves {
			c.s.refreshIndex(m.vid)
		}
	}
}

// A failed cleanup leaves an extra copy. Never remove the source if the
// destination disconnected or either directory has since been replaced.
func (m homeMove) retire(dest privateBase) bool {
	if !mounted(dest.root, dest.root.Name(), dest.marker) || !sameHome(dest.root, m.staged, m.copy) {
		return false
	}
	parent, err := os.OpenRoot(filepath.Dir(m.source))
	if err != nil {
		return false
	}
	defer parent.Close()
	current, err := parent.Lstat(m.vid)
	return err == nil && os.SameFile(m.original, current) && stamp(m.original) == stamp(current) && parent.RemoveAll(m.vid) == nil
}

// A committed location change deletes its journal in the same transaction.
// Clean up interrupted copies only on the enrolled filesystem and only when
// the directory's identity still matches. Leave other entries untouched.
func (s *Server) recoverHomeCopies() {
	for _, row := range s.rows(`SELECT h.*,v.location FROM home_copies h JOIN volumes v ON v.id=h.vid`) {
		func() {
			defer func() {
				if e := recover(); e != nil {
					s.Logger().Error("Private storage copy cleanup failed", "reason", logReason(e))
				}
			}()
			vid, base, tmp := row["vid"].(string), row["base"].(string), row["stage"].(string)
			root := s.openRoot(base, []string{s.Config.Data})
			defer root.Close()
			require(mounted(root, base, row["marker"].(string)), 409, "Restore the private storage mount to finish cleanup")
			require(filepath.Dir(tmp) == personalDir && filepath.Base(tmp) != vid && safeName(vid), 409, "Invalid private storage copy")
			for _, p := range []string{tmp, filepath.Join(personalDir, vid)} {
				require(filepath.Join(base, p) != row["location"], 409, "Cannot clean up an active drive")
				st, e := root.Lstat(p)
				if errors.Is(e, fs.ErrNotExist) {
					continue
				}
				check(e)
				if st.IsDir() && linkIdentity(st) == row["identity"] {
					check(root.RemoveAll(p))
				}
			}
			run(s.db, "DELETE FROM home_copies WHERE vid=?", vid)
		}()
	}
}
