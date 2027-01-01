package server

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"os"
)

// Shared paths may disappear or change outside Lunaris. As with listing,
// ignore links and special files. Never descend through a replaced parent.
func sharedFile(root *os.Root, p string) (fs.FileInfo, error) {
	st, err := visibleEntry(root, p)
	if st != nil && !st.Mode().IsRegular() {
		return nil, nil
	}
	return st, err
}

func visibleEntry(root *os.Root, p string) (fs.FileInfo, error) {
	var st fs.FileInfo
	var err error
	for prefix, name := range pathComponents(p) {
		if !safeName(name) || st != nil && !st.IsDir() {
			return nil, nil
		}
		st, err = root.Lstat(prefix)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
	}
	if !st.Mode().IsRegular() && !st.IsDir() {
		return nil, nil
	}
	return st, nil
}

// Import legacy publications once. An old path alone is insufficient
// evidence of ownership, especially after replacement or external edits.
func (s *Server) importOwnership() {
	if s.exists("SELECT 1 FROM settings WHERE key='ownership'") {
		return
	}
	s.tx(func(t *sql.Tx) {
		rows, e := t.Query(`SELECT v.root,j.vid,j.target,j.uid,j.stamp FROM uploads j
 JOIN volumes v ON v.id=j.vid WHERE j.state='done' AND j.vid NOT IN (SELECT vid FROM homes)
 ORDER BY j.rowid`)
		check(e)
		defer rows.Close()
		for rows.Next() {
			var key, vid, p, uid, stored string
			check(rows.Scan(&key, &vid, &p, &uid, &stored))
			if root := s.roots[key]; root != nil {
				if st, e := sharedFile(root, p); e == nil && st != nil && stamp(st) == stored {
					attribute(t, vid, p, uid, st.Size())
				}
			}
		}
		check(rows.Err())
		run(t, "INSERT INTO settings VALUES('ownership','1')")
	})
}

// The stable file ID carries ownership across moves. Removing an ID (delete,
// undo, expiry or volume replacement) cascades to its accounting record.
func attribute(t *sql.Tx, vid, path, uid string, size int64) {
	run(t, "INSERT OR IGNORE INTO files VALUES(?,?,?)", token(), vid, path)
	run(t, `INSERT OR REPLACE INTO ownership(fid,uid,size)
 SELECT id,?,? FROM files WHERE vid=? AND path=?`, uid, size, vid, path)
}

type moveSource struct{ uid, vid, path string }

func (s *Server) used(ctx context.Context, u user) int64 {
	used, _ := s.usageBytes(ctx, u)
	return used
}

// Capture the private subtotal during the same walk used for account quotas.
func (s *Server) usageBytes(ctx context.Context, u user) (used, privateUsed int64) {
	require(u.home != nil, 409, "Personal storage unavailable")
	// Skip exactly the paths already charged at their destinations. A fixed
	// byte deduction would over-credit a folder as its children disappear.
	skip := make(map[string]map[string]bool)
	s.retiring.Range(func(k, _ any) bool {
		src := k.(moveSource)
		if src.uid == u.ID {
			if skip[src.vid] == nil {
				skip[src.vid] = make(map[string]bool)
			}
			skip[src.vid][src.path] = true
		}
		return true
	})
	privateUsed = u.home.sizeExcept(ctx, "", skip[u.home.ID]) + s.retainedBytes(u.home.ID)
	var retained int64
	check(s.db.QueryRow("SELECT coalesce(sum(o.size),0) FROM retained_owners o JOIN retained h ON h.id=o.id WHERE o.uid=? AND h.state IN ('stored','restoring','purging')", u.ID).Scan(&retained))
	used = privateUsed + retained
	rows, e := s.db.QueryContext(ctx, `SELECT v.root,f.vid,f.path,o.size FROM ownership o
 JOIN files f ON f.id=o.fid JOIN volumes v ON v.id=f.vid WHERE o.uid=?`, u.ID)
	check(e)
	defer rows.Close()
	for rows.Next() {
		var key, vid, p string
		var size int64
		check(rows.Scan(&key, &vid, &p, &size))
		if paths := skip[vid]; paths != nil && insideFolder(paths, p) {
			continue
		}
		// Retain the recorded allocation while a shared mount is offline.
		if root := s.roots[key]; root != nil {
			st, e := sharedFile(root, p)
			if e == nil {
				if st == nil {
					continue
				}
				size = st.Size()
			}
		}
		used += size
	}
	check(rows.Err())
	return used, privateUsed
}
