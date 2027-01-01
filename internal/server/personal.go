package server

import (
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

const personalDir = stage + "-homes"
const homeName = "Private files"

func (s *Server) profileVolumes(u user) []volume {
	volumes := s.volumes(u)
	nameSharedVolumes(volumes)
	drives := s.mountDrives(u)
	for i, v := range volumes {
		if v.Personal {
			volumes[i].OwnerBrowsing = v.ownerBrowsing(u.ID)
		}
		if drives.byID != nil && v.permits("", List) {
			path := url.URL{Path: "/" + drives.name(v.ID) + "/"}
			if s.protocols.dav {
				volumes[i].WebDAVPath = path.EscapedPath()
			}
			if s.protocols.listener != nil {
				volumes[i].SFTPPath = path.Path
			}
		}
	}
	return volumes
}

// Older setup wizards suggested "My files" for the first shared volume.
// Keep that label and the private drive's name unambiguous in both clients.
func nameSharedVolumes(volumes []volume) {
	used := make(map[string]bool, len(volumes))
	for _, v := range volumes {
		used[v.Name] = true
	}
	for i, v := range volumes {
		if v.Personal || v.Name != "My files" && v.Name != homeName {
			continue
		}
		name := "Shared storage"
		for n := 2; used[name]; n++ {
			name = fmt.Sprintf("Shared storage (%d)", n)
		}
		volumes[i].Name = name
		used[name] = true
	}
}

// Keep the location stable even when the first shared volume is detached.
// Only the direct parent may itself be a shared volume. Its reserved child
// cannot be listed, moved or deleted through the file API.
func (s *Server) personalBase() string {
	var base string
	scanOptional(s.db.QueryRow("SELECT value FROM settings WHERE key='personalBase'"), &base)
	return base
}

// Retain mount protection for removed accounts as well. Their files stay
// on disk but their locations no longer participate in default moves.
const privateBases = `SELECT value AS base FROM settings WHERE key='personalBase'
 UNION SELECT base FROM home_locations`

const privateMounts = `SELECT b.base,coalesce(m.marker,'') marker FROM (` + privateBases + `) b
 LEFT JOIN storage_markers m ON m.location=b.base ORDER BY b.base`

const activePrivateMounts = `SELECT b.base,coalesce(m.marker,'') marker FROM (
 SELECT value base FROM settings WHERE key='personalBase'
 UNION SELECT h.base FROM home_locations h JOIN users u ON u.id=h.uid) b
 LEFT JOIN storage_markers m ON m.location=b.base ORDER BY b.base`

func (s *Server) checkSharedPath(real string) {
	for part := range strings.SplitSeq(real, "/") {
		require(!strings.EqualFold(part, personalDir), 400, "Personal storage cannot be shared")
	}
	for _, base := range s.textColumn(privateBases) {
		checkBaseOverlap(real, base)
	}
}

func checkBaseOverlap(a, b string) {
	require(a == b || !containsDir(a, b) && !containsDir(b, a), 400, "Use a separate directory or the exact root of an existing drive")
}

type privateBase struct {
	root   *os.Root
	marker string
}

func (b privateBase) save(t *sql.Tx, uid string, custom bool) {
	require(mounted(b.root, b.root.Name(), b.marker), 409, "Private storage disconnected during the change")
	storeMarker(t, b.root, b.marker)
	if uid == "" {
		run(t, "INSERT INTO settings VALUES('personalBase',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", b.root.Name())
	} else {
		run(t, `INSERT INTO home_locations(uid,base,custom) VALUES(?,?,?)
        ON CONFLICT(uid) DO UPDATE SET base=excluded.base,custom=excluded.custom`, uid, b.root.Name(), custom)
	}
}

// Resolve and check every overlap before touching the selected directory.
// Only a shared root itself is safe to reuse: its reserved child is hidden.
func (s *Server) prepareBase(p string, shared []string) privateBase {
	root := s.openRoot(p, []string{s.Config.Data})
	ok := false
	defer func() {
		if !ok {
			root.Close()
		}
	}()
	real := root.Name()
	for part := range strings.SplitSeq(real, "/") {
		require(!strings.HasPrefix(strings.ToLower(part), stage), 400, "Choose the parent directory outside reserved Lunaris folders")
	}
	for _, other := range shared {
		checkBaseOverlap(real, other)
	}
	for _, base := range s.textColumn(privateBases) {
		checkBaseOverlap(real, base)
	}
	marker := s.rootMarker(root, true)
	ensureHomes(root)
	// Existing installations may have a readable but unwritable homes folder.
	probe := filepath.Join(personalDir, token())
	require(root.Mkdir(probe, 0700) == nil, 409, "Cannot write to private storage. Check directory permissions.")
	check(root.Remove(probe))
	ok = true
	return privateBase{root, marker}
}

func ensureHomes(parent *os.Root) {
	if e := parent.Mkdir(personalDir, 0700); !errors.Is(e, fs.ErrExist) {
		require(e == nil, 409, "Cannot create the private storage directory. Check directory permissions.")
	}
	st, e := parent.Lstat(personalDir)
	require(e == nil && st.IsDir(), 409, "Invalid personal storage directory")
}

// Called with rootsMu held. Generate names independently of user names and
// provider subjects. Never adopt an existing directory for a new account.
func (s *Server) provision(uid string) {
	if s.exists("SELECT 1 FROM homes WHERE uid=?", uid) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.exists("SELECT 1 FROM homes WHERE uid=?", uid) {
		return
	}
	var base string
	if !scanOptional(s.db.QueryRow("SELECT base FROM home_locations WHERE uid=?", uid), &base) {
		moving := s.moving.Load()
		require(moving == nil || moving.uid != "", 409, "Private storage is moving. Sign in again after the move.")
		base = s.personalBase()
	}
	fallback := base == ""
	if fallback {
		var key string
		row := s.db.QueryRow("SELECT root,location FROM volumes WHERE enabled=1 AND id NOT IN (SELECT vid FROM homes) ORDER BY rowid LIMIT 1")
		if !scanOptional(row, &key, &base) || s.roots[key] == nil {
			// Existing installations can have every shared volume offline.
			// Let an administrator restore storage before provisioning.
			var admin bool
			check(s.db.QueryRow("SELECT admin FROM users WHERE id=?", uid).Scan(&admin))
			require(admin, 409, "Personal storage is unavailable. Contact the administrator.")
			return
		}
	}
	parent := s.openRoot(base, []string{s.Config.Data})
	defer parent.Close()
	require(mounted(parent, base, s.marker(base)), 409, "Personal storage unavailable")
	ensureHomes(parent)
	id := token()
	rel := filepath.Join(personalDir, id)
	check(parent.Mkdir(rel, 0700))
	committed := false
	defer func() {
		if !committed {
			_ = parent.Remove(rel)
		}
	}()
	s.tx(func(t *sql.Tx) {
		if fallback {
			run(t, "INSERT INTO settings VALUES('personalBase',?)", base)
		}
		run(t, "INSERT OR IGNORE INTO home_locations(uid,base) VALUES(?,?)", uid, base)
		run(t, "INSERT INTO volumes(id,name,root,location) VALUES(?,?,?,?)", id, personalDir+"-"+id, id, filepath.Join(base, rel))
		run(t, "INSERT INTO homes(uid,vid) VALUES(?,?)", uid, id)
	})
	committed = true
	s.refreshIndex(id)
}

// Pin only the requesting account's directory for the lifetime of a request.
// Opening every account at startup would consume a descriptor per user.
func (s *Server) openHome(uid string) *volume {
	if moving := s.moving.Load(); moving != nil && moving.affected[uid] {
		return nil
	}
	return s.storedHome(uid)
}

func (s *Server) storedHome(uid string) *volume {
	var id, location, base, marker string
	if !scanOptional(s.db.QueryRow(`SELECT v.id,v.location,b.base,coalesce(m.marker,'') FROM homes h
 JOIN volumes v ON v.id=h.vid JOIN home_locations b ON b.uid=h.uid
 LEFT JOIN storage_markers m ON m.location=b.base WHERE h.uid=?`, uid), &id, &location, &base, &marker) {
		return nil
	}
	require(base != "" && location == filepath.Join(base, personalDir, id), 409, "Invalid personal storage path")
	// Losing a mount must not prevent access to administration or other
	// volumes. Account quota checks fail closed while the home is offline.
	defer func() {
		if e := recover(); e != nil {
			if _, ok := e.(fault); !ok {
				panic(e)
			}
		}
	}()
	if !homeBaseReady(base, marker) {
		return nil
	}
	root := s.openRoot(location, []string{s.Config.Data})
	if root.Name() != location {
		root.Close()
		fail(409, "Personal storage path changed")
	}
	return &volume{ID: id, Name: homeName, Rights: All, Root: root, Personal: true, privateOwner: uid}
}
