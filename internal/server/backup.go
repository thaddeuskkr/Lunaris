package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"os"
	"path"
	"slices"
	"strings"
)

// PrepareBackup is an offline operation. Use the same data lock, root
// validation and database migrations as the server, without starting any
// listeners or workers. A normal boot consumes the manifest once.
func PrepareBackup() error {
	s, err := openServer(nil, true, os.Stderr)
	if err == nil {
		s.Close()
	}
	return err
}

// Include names, types, file lengths and bytes, in a stable order. Device
// and inode numbers need not survive a copy. No links are followed.
func hashTree(ctx context.Context, root *os.Root, name string, expected fs.FileInfo, h hash.Hash, buf []byte) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f, err := root.Open(name)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	if linkIdentity(st) != linkIdentity(expected) {
		return fmt.Errorf("entry changed during verification")
	}
	if st.IsDir() {
		names, err := f.Readdirnames(-1)
		if err != nil {
			return err
		}
		slices.Sort(names)
		fmt.Fprintf(h, "d%d:", len(names))
		for _, child := range names {
			p := path.Join(name, child)
			info, err := root.Lstat(p)
			if err != nil {
				return err
			}
			if !info.IsDir() && !info.Mode().IsRegular() {
				return fmt.Errorf("unsupported directory entry")
			}
			fmt.Fprintf(h, "%d:%s", len(child), child)
			if err := hashTree(ctx, root, p, info, h, buf); err != nil {
				return err
			}
		}
	} else {
		fmt.Fprintf(h, "f%d:", st.Size())
		if n, err := io.CopyBuffer(h, io.LimitReader(progressReader{ctx, f}, st.Size()), buf); err != nil || n != st.Size() {
			return fmt.Errorf("incomplete backup verification")
		}
	}
	after, err := root.Lstat(name)
	if err != nil || stamp(st) != stamp(after) {
		return fmt.Errorf("entry changed during verification")
	}
	return nil
}

// Only entries whose existing identity still matches may enter the manifest.
// In particular a previously broken link must never become live again just
// because a different file now has the same name.
const identityTargets = `SELECT f.vid,f.path,l.identity AS identity,'' AS vault FROM shares l JOIN files f ON f.id=l.fid WHERE l.identity NOT LIKE 'set:%'
 UNION SELECT f.vid,f.path,d.identity,'' FROM direct_shares d JOIN files f ON f.id=d.fid
 UNION SELECT f.vid,f.path,m.identity,'' FROM share_items m JOIN files f ON f.id=m.fid
 UNION SELECT vid,'',stamp,id FROM retained WHERE state='stored'
 UNION SELECT vid,target,'upload:'||stamp,'' FROM uploads WHERE state='done'`

const backupTargets = identityTargets + " AND ttl>0"
const moveTargets = identityTargets + ` AND (ttl>0 OR finished>=unixepoch()-86400)
 UNION SELECT destination,current,'undo:'||stamp,'' FROM undo_steps WHERE trash='' AND expires>unixepoch()`

func (s *Server) backupRoot(vid string) *os.Root {
	var key, uid, location string
	check(s.db.QueryRow("SELECT root,location,coalesce(h.uid,'') FROM volumes v LEFT JOIN homes h ON h.vid=v.id WHERE v.id=?", vid).Scan(&key, &location, &uid))
	if uid != "" {
		home := s.openHome(uid)
		require(home != nil && home.ID == vid, 409, "Private storage unavailable for backup")
		return home.Root
	}
	root := s.roots[key]
	require(mounted(root, location, s.marker(location)), 409, "Shared storage unavailable for backup")
	pin, e := root.OpenRoot(".")
	check(e)
	return pin
}

func backupIdentity(st fs.FileInfo, old string) string {
	if strings.HasPrefix(old, "undo:") {
		return "undo:" + stamp(st)
	}
	if strings.HasPrefix(old, "upload:") {
		return "upload:" + stamp(st)
	}
	return linkIdentity(st)
}

func (s *Server) backupManifest(restore bool) {
	if !restore {
		require(s.settings.Load().Revision > 0, 409, "Finish setup before preparing a backup")
		require(!s.exists(`SELECT 1 FROM replacements UNION ALL SELECT 1 FROM copy_stages
    UNION ALL SELECT 1 FROM retained WHERE state<>'stored'
    UNION ALL SELECT 1 FROM uploads WHERE state IN ('publishing','abandoned','guest') LIMIT 1`), 409, "Finish recovery before preparing a backup")
	}
	query := backupTargets
	if restore {
		query = "SELECT * FROM backup_manifest"
	}
	rows := s.rows(query)
	if len(rows) == 0 {
		return
	}
	changes := make([]identityChange, 0, len(rows))
	buf := make([]byte, 256<<10)
	skipped := 0
	for _, r := range rows {
		func() {
			vid, p, id, old := r["vid"].(string), r["path"].(string), r["vault"].(string), r["identity"].(string)
			root := s.backupRoot(vid)
			defer root.Close()
			var st fs.FileInfo
			var err error
			if id != "" {
				p = vault(id)
				st, err = root.Lstat(p)
			} else {
				st, err = visibleEntry(root, p)
			}
			if os.IsNotExist(err) || (err == nil && st == nil) {
				require(!restore, 409, "Missing backup entry. Verify the restored drives before starting.")
				skipped++
				return
			}
			check(err)
			require(st.IsDir() || st.Mode().IsRegular(), 409, "Unexpected backup entry")
			current := backupIdentity(st, old)
			if !restore && old != current {
				skipped++
				return
			}
			sum := sha256.New()
			check(hashTree(context.Background(), root, p, st, sum, buf))
			value := hex.EncodeToString(sum.Sum(nil))
			if restore {
				require(value == r["fingerprint"], 409, "Backup contents do not match the prepared manifest. Verify the restored drives before starting.")
				if current == old {
					return
				}
				value = current
			}
			changes = append(changes, identityChange{vid, p, id, old, value})
		}()
	}
	// No database write transaction is held while reading a potentially huge
	// tree. All rebindings and consumption of the one-use proof commit together.
	s.tx(func(t *sql.Tx) {
		run(t, "DELETE FROM backup_manifest")
		for _, c := range changes {
			if !restore {
				run(t, "INSERT INTO backup_manifest(vid,path,vault,identity,fingerprint) VALUES(?,?,?,?,?)", c.vid, c.p, c.id, c.old, c.value)
			} else {
				c.apply(t)
			}
		}
	})
	s.Logger().Info("Backup manifest processed", "restore", restore, "recorded_or_rebound", len(changes), "unavailable", skipped)
}

type identityChange struct{ vid, p, id, old, value string }

func (c identityChange) apply(t *sql.Tx) {
	switch {
	case c.id != "":
		run(t, "UPDATE retained SET stamp=? WHERE id=? AND vid=? AND stamp=? AND state='stored'", c.value, c.id, c.vid, c.old)
	case strings.HasPrefix(c.old, "undo:"):
		run(t, "UPDATE undo_steps SET stamp=? WHERE destination=? AND current=? AND stamp=? AND trash=''", strings.TrimPrefix(c.value, "undo:"), c.vid, c.p, strings.TrimPrefix(c.old, "undo:"))
	case strings.HasPrefix(c.old, "upload:"):
		run(t, "UPDATE uploads SET stamp=? WHERE vid=? AND target=? AND stamp=? AND state='done'", strings.TrimPrefix(c.value, "upload:"), c.vid, c.p, strings.TrimPrefix(c.old, "upload:"))
	default:
		for _, table := range []string{"shares", "share_items", "direct_shares"} {
			run(t, "UPDATE "+table+" SET identity=? WHERE identity=? AND fid IN (SELECT id FROM files WHERE vid=? AND path=?)", c.value, c.old, c.vid, c.p)
		}
	}
}
