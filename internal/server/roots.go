package server

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
)

func (s *Server) locations(except string) []string {
	paths := s.textColumn("SELECT location FROM volumes WHERE id<>? AND id NOT IN (SELECT vid FROM homes)", except)
	return append([]string{s.Config.Data}, paths...)
}

// Match a path or a descendant on a component boundary. Callers choose
// the folding rules appropriate to filesystem paths or folder permissions.
func withinPath(dir, p string) bool {
	tail, ok := strings.CutPrefix(p, dir)
	return ok && (tail == "" || tail[0] == '/')
}

func containsDir(dir, p string) bool {
	return withinPath(strings.ToLower(dir), strings.ToLower(p))
}
func (s *Server) openRoot(p string, others []string) *os.Root {
	require(strings.TrimSpace(p) != "", 400, "Enter an existing directory path")
	if (p == "storage" || p == "./storage") && s.Config.StorageBase == "" {
		check(os.MkdirAll(p, 0750))
	}
	abs, e := filepath.Abs(p)
	require(e == nil, 400, "Invalid directory")
	real, e := filepath.EvalSymlinks(abs)
	require(e == nil, 400, "Directory is missing or inaccessible to the server")
	require(real != "/" && !containsDir("/proc", real) && !containsDir("/sys", real) && !containsDir("/dev", real), 400, "Choose a storage directory")
	require(s.events == nil || !containsDir(real, s.events.executable), 400, "A drive cannot contain the event hook")
	if base := s.Config.StorageBase; base != "" {
		rel, e := filepath.Rel(base, real)
		require(e == nil && filepath.IsLocal(rel), 403, "Directory is outside the storage boundary")
	}
	for _, other := range others {
		require(!containsDir(other, real) && !containsDir(real, other), 400, "Storage directories must be separate from each other and the data directory")
	}
	root, e := os.OpenRoot(real)
	require(e == nil, 400, "Cannot open this directory")
	return root
}
func (s *Server) loadRoots() {
	// An upgraded installation already has a single saved base. Pin every
	// legacy home before accepting edits, including temporarily offline ones.
	run(s.db, `INSERT OR IGNORE INTO home_locations(uid,base)
      SELECT h.uid,b.value FROM homes h JOIN settings b ON b.key='personalBase'`)
	private := map[string]bool{}
	for _, row := range s.rows(privateMounts) {
		base := row["base"].(string)
		private[base] = true
		if row["marker"] != "" {
			continue
		}
		func() {
			defer func() {
				if e := recover(); e != nil {
					s.Logger().Error("Private storage unavailable", "reason", logReason(e))
				}
			}()
			root := s.openRoot(base, []string{s.Config.Data})
			defer root.Close()
			st, err := root.Lstat(personalDir)
			require(root.Name() == base && err == nil && st.IsDir(), 409, "Missing private storage")
			storeMarker(s.db, root, s.rootMarker(root, false))
		}()
	}
	rows := s.rows("SELECT id,root,location FROM volumes WHERE id NOT IN (SELECT vid FROM homes)")
	for _, row := range rows {
		func() {
			id, key, p := row["id"].(string), row["root"].(string), row["location"].(string)
			defer func() {
				if e := recover(); e != nil {
					s.Logger().Error("Volume unavailable", "volume", logID(id), "reason", logReason(e))
				}
			}()
			s.checkSharedPath(p)
			others := []string{s.Config.Data}
			for _, other := range rows {
				if other["id"] != id {
					others = append(others, other["location"].(string))
				}
			}
			root := s.openRoot(p, others)
			defer func() {
				if root != nil {
					root.Close()
				}
			}()
			require(root.Name() == p, 409, "Directory path changed")
			if private[p] {
				require(mounted(root, p, s.marker(p)), 409, "Private storage unavailable")
			} else {
				storeMarker(s.db, root, s.rootMarker(root, false))
			}
			s.roots[key] = root
			root = nil
		}()
	}
}

type volumeChange struct {
	ID, Name, Root            string
	Quota                     int64
	Disabled, Remove, Confirm bool
	Rules                     *driveRules
}

// A new directory gets a fresh identity. Never replay old grants, file IDs,
// archive requests, expiry or undo actions against an unrelated tree.
func (s *Server) changeVolume(in volumeChange) string {
	require(in.Quota >= 0, 400, "Invalid quota")
	require(s.rootsMu.TryLock(), 409, "Storage is busy. Try again after current file requests finish.")
	defer s.rootsMu.Unlock()
	require(s.moving.Load() == nil, 409, "Private storage is being moved.")
	defer s.refreshMountDrives()
	defer s.refreshIndex("")
	s.mu.Lock()
	defer s.mu.Unlock()
	defer s.invalidateUsage(in.ID)
	var key, oldPath string
	if in.ID != "" {
		check(s.db.QueryRow("SELECT root,location FROM volumes WHERE id=? AND id NOT IN (SELECT vid FROM homes)", in.ID).Scan(&key, &oldPath))
	}
	if in.ID != "" && !in.Remove && in.Root == oldPath && mounted(s.roots[key], oldPath, s.marker(oldPath)) {
		if in.Rules != nil {
			s.validateRules(s.access(user{Admin: true}, in.ID, All), *in.Rules)
		}
		s.tx(func(t *sql.Tx) {
			run(t, "UPDATE volumes SET name=?,quota=?,enabled=? WHERE id=?", in.Name, in.Quota, !in.Disabled, in.ID)
			if in.Rules != nil {
				storeRules(t, in.ID, in.Rules)
			}
		})
		return in.ID
	}
	require(in.Rules == nil, 409, "Save or discard rule changes before replacing or reconnecting a drive")
	require(!in.Remove || in.ID != "", 400, "Select a volume")
	replacing := in.ID != "" && (in.Remove || in.Root != oldPath)
	if replacing {
		require(!s.exists("SELECT 1 FROM retained WHERE vid=? LIMIT 1", in.ID), 409, "Restore or permanently remove retained items before detaching this drive")
		require(in.Confirm, 409, "Confirm detaching this directory and resetting its permissions, file IDs and history")
		require(!s.exists("SELECT 1 FROM uploads WHERE vid=? AND (state IN ('active','publishing','abandoned','guest') OR (state='done' AND ttl>0)) LIMIT 1", in.ID), 409, "Finish or cancel pending uploads and resolve scheduled expirations first")
	}
	id := token()
	var next *os.Root
	if !in.Remove {
		next = s.openRoot(in.Root, s.locations(in.ID))
		defer func() {
			if next != nil {
				next.Close()
			}
		}()
	}
	var marker string
	if next != nil {
		s.checkSharedPath(next.Name())
		marker = s.rootMarker(next, true)
	}
	if in.ID != "" && !replacing {
		require(next.Name() == oldPath, 409, "Storage path changed")
		s.tx(func(t *sql.Tx) {
			storeMarker(t, next, marker)
			run(t, "UPDATE volumes SET name=?,quota=?,enabled=? WHERE id=?", in.Name, in.Quota, !in.Disabled, in.ID)
		})
		if old := s.roots[key]; old != nil {
			old.Close()
		}
		s.roots[key] = next
		next = nil
		return in.ID
	}
	s.tx(func(t *sql.Tx) {
		if replacing {
			run(t, "DELETE FROM uploads WHERE vid=?", in.ID)
			run(t, "DELETE FROM files WHERE vid=?", in.ID)
			run(t, "DELETE FROM volumes WHERE id=?", in.ID)
			run(t, "DELETE FROM storage_markers WHERE location=? AND location NOT IN ("+privateBases+")", oldPath)
		}
		if next != nil {
			storeMarker(t, next, marker)
			run(t, "INSERT INTO volumes(id,name,root,location,quota,enabled) VALUES(?,?,?,?,?,?)", id, in.Name, id, next.Name(), in.Quota, !in.Disabled)
		}
	})
	if previous := s.roots[key]; previous != nil {
		previous.Close()
		delete(s.roots, key)
	}
	if next != nil {
		s.roots[id] = next
		next = nil
		return id
	}
	return in.ID
}
