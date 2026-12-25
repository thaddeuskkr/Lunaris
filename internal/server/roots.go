package server

import (
	"database/sql"
	"log"
	"os"
	"path/filepath"
	"strings"
)

func (s *Server) locations(except string) []string {
	paths := []string{s.Config.Data}
	for _, row := range s.rows("SELECT location FROM volumes WHERE id<>? AND id NOT IN (SELECT vid FROM homes)", except) {
		paths = append(paths, row["location"].(string))
	}
	return paths
}
func containsDir(dir, p string) bool {
	return strings.HasPrefix(strings.ToLower(p)+"/", strings.ToLower(dir)+"/")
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
	for _, row := range s.rows("SELECT id,root,location FROM volumes WHERE id NOT IN (SELECT vid FROM homes)") {
		func() {
			id, key, p := row["id"].(string), row["root"].(string), row["location"].(string)
			defer func() {
				if e := recover(); e != nil {
					log.Printf("Volume %s unavailable: %v", id, e)
				}
			}()
			s.checkSharedPath(p)
			root := s.openRoot(p, s.locations(id))
			if root.Name() != p {
				root.Close()
				fail(409, "Directory path changed")
			}
			s.roots[key] = root
		}()
	}
}

type volumeChange struct {
	ID, Name, Root            string
	Quota                     int64
	Disabled, Remove, Confirm bool
}

// A new directory gets a fresh identity. Never replay old grants, file IDs,
// archive requests, expiry or undo actions against an unrelated tree.
func (s *Server) changeVolume(in volumeChange) string {
	require(in.Quota >= 0, 400, "Invalid quota")
	require(s.rootsMu.TryLock(), 409, "Storage is busy. Try again after current file requests finish.")
	defer s.rootsMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	var key, oldPath string
	if in.ID != "" {
		check(s.db.QueryRow("SELECT root,location FROM volumes WHERE id=? AND id NOT IN (SELECT vid FROM homes)", in.ID).Scan(&key, &oldPath))
	}
	if in.ID != "" && !in.Remove && in.Root == oldPath && s.roots[key] != nil {
		run(s.db, "UPDATE volumes SET name=?,quota=?,enabled=? WHERE id=?", in.Name, in.Quota, !in.Disabled, in.ID)
		return in.ID
	}
	require(!in.Remove || in.ID != "", 400, "Select a volume")
	replacing := in.ID != "" && (in.Remove || in.Root != oldPath)
	if replacing {
		require(in.Confirm, 409, "Confirm detaching this directory and resetting its permissions, file IDs and history")
		require(len(s.rows("SELECT 1 FROM uploads WHERE vid=? AND (state IN ('active','publishing','abandoned') OR (state='done' AND ttl>0)) LIMIT 1", in.ID)) == 0, 409, "Finish or cancel pending uploads and resolve scheduled expirations first")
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
	if next != nil {
		s.checkSharedPath(next.Name())
	}
	if in.ID != "" && !replacing {
		require(next.Name() == oldPath, 409, "Storage path changed")
		run(s.db, "UPDATE volumes SET name=?,quota=?,enabled=? WHERE id=?", in.Name, in.Quota, !in.Disabled, in.ID)
		s.roots[key] = next
		next = nil
		return in.ID
	}
	s.tx(func(t *sql.Tx) {
		if replacing {
			run(t, "DELETE FROM uploads WHERE vid=?", in.ID)
			run(t, "DELETE FROM files WHERE vid=?", in.ID)
			run(t, "DELETE FROM volumes WHERE id=?", in.ID)
		}
		if next != nil {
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
