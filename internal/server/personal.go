package server

import (
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"strings"
)

const personalDir = stage + "-homes"
const homeName = "Private files"

// Older setup wizards suggested "My files" for the first shared volume.
// Keep that label and the private drive's name unambiguous in the browser.
func (s *Server) profileVolumes(u user) []volume {
	volumes := s.volumes(u)
	used := make(map[string]bool, len(volumes))
	for _, v := range volumes {
		used[v.Name] = true
	}
	for i, v := range volumes {
		if v.Personal || (v.Name != "My files" && v.Name != homeName) {
			continue
		}
		name := "Shared storage"
		for n := 2; used[name]; n++ {
			name = fmt.Sprintf("Shared storage (%d)", n)
		}
		volumes[i].Name = name
		used[name] = true
	}
	return volumes
}

// Keep the location stable even when the first shared volume is detached.
// Only the direct parent may itself be a shared volume. Its reserved child
// cannot be listed, moved or deleted through the file API.
func (s *Server) personalBase() string {
	var base string
	err := s.db.QueryRow("SELECT value FROM settings WHERE key='personalBase'").Scan(&base)
	if err != sql.ErrNoRows {
		check(err)
	}
	return base
}

func (s *Server) checkSharedPath(real string) {
	for _, part := range strings.Split(real, "/") {
		require(!strings.EqualFold(part, personalDir), 400, "Personal storage cannot be shared")
	}
	if base := s.personalBase(); base != "" {
		require(!containsDir(real, base) || strings.EqualFold(real, base), 400, "Directory contains personal storage")
	}
}

// Called with rootsMu held. Generate names independently of user names and
// provider subjects. Never adopt an existing directory for a new account.
func (s *Server) provision(uid string) {
	if len(s.rows("SELECT 1 FROM homes WHERE uid=?", uid)) != 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.rows("SELECT 1 FROM homes WHERE uid=?", uid)) != 0 {
		return
	}
	base := s.personalBase()
	if base == "" {
		var key string
		e := s.db.QueryRow("SELECT root,location FROM volumes WHERE enabled=1 AND id NOT IN (SELECT vid FROM homes) ORDER BY rowid LIMIT 1").Scan(&key, &base)
		if e != sql.ErrNoRows {
			check(e)
		}
		if e == sql.ErrNoRows || s.roots[key] == nil {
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
	require(parent.Name() == base, 409, "Personal storage path changed")
	if e := parent.Mkdir(personalDir, 0700); !errors.Is(e, fs.ErrExist) {
		check(e)
	}
	st, e := parent.Lstat(personalDir)
	check(e)
	require(st.IsDir(), 409, "Invalid personal storage directory")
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
		run(t, "INSERT OR IGNORE INTO settings VALUES('personalBase',?)", base)
		run(t, "INSERT INTO volumes(id,name,root,location) VALUES(?,?,?,?)", id, personalDir+"-"+id, id, filepath.Join(base, rel))
		run(t, "INSERT INTO homes(uid,vid) VALUES(?,?)", uid, id)
	})
	committed = true
}

// Pin only the requesting account's directory for the lifetime of a request.
// Opening every account at startup would consume a descriptor per user.
func (s *Server) openHome(uid string) *volume {
	var id, location, base string
	e := s.db.QueryRow("SELECT v.id,v.location,(SELECT value FROM settings WHERE key='personalBase') FROM homes h JOIN volumes v ON v.id=h.vid WHERE h.uid=?", uid).Scan(&id, &location, &base)
	if e == sql.ErrNoRows {
		return nil
	}
	check(e)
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
	root := s.openRoot(location, []string{s.Config.Data})
	if root.Name() != location {
		root.Close()
		fail(409, "Personal storage path changed")
	}
	return &volume{ID: id, Name: homeName, Rights: All, Root: root, Personal: true}
}
