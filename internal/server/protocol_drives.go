package server

import (
	"encoding/hex"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Finder takes folder names from href, even when displayname is present.
// Reserve the site's routes before assigning names. A drive must never take
// over an API, workspace, probe or asset URL, even for a DAV-only method.
func reservedMountNames(ui fs.FS, workspacePaths []string) map[string]bool {
	reserved := map[string]bool{"api": true, "assets": true, "healthz": true, "readyz": true, "dav": true}
	for _, p := range workspacePaths {
		first, _, _ := strings.Cut(p[1:], "/")
		reserved[foldPath(first)] = true
	}
	for _, entry := range checked(fs.ReadDir(ui, ".")) {
		reserved[foldPath(entry.Name())] = true
	}
	return reserved
}

func mountDriveID(name string) bool {
	if len(name) != 48 {
		return false
	}
	_, err := hex.DecodeString(name)
	return err == nil
}

func (s *Server) davRoute(r *http.Request) bool {
	first, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	if mountDriveID(first) || s.finderRoot(r) {
		return true
	}
	if s.protocols.reserved[foldPath(first)] || strings.HasPrefix(first, ".") {
		return false
	}
	// Challenge DAV probes without revealing which drive names exist. Leave
	// ordinary browser requests (including missing pages) to the site.
	switch r.Method {
	case "OPTIONS", "PROPFIND", "PROPPATCH", "LOCK", "UNLOCK", "MKCOL", "COPY", "MOVE", "PUT", "DELETE":
		return true
	case "GET", "HEAD":
		_, _, basic := r.BasicAuth()
		return first != "" && basic
	}
	return false
}

// Shared names are independent of the app password's scope and of which
// disks happen to be online. Only mount.access and mount.list grant access.
type mountDrives struct {
	byID, byName map[string]string
	home         string
}

// Publish an immutable pair of maps at startup and under rootsMu on edits.
func (s *Server) refreshMountDrives() {
	if s.protocols.reserved == nil {
		return
	}
	var volumes []volume
	for row := range s.query("SELECT id,name FROM volumes WHERE id NOT IN (SELECT vid FROM homes) ORDER BY name,id") {
		var v volume
		check(row.Scan(&v.ID, &v.Name))
		volumes = append(volumes, v)
	}
	nameSharedVolumes(volumes)
	drives := mountDrives{byID: make(map[string]string), byName: make(map[string]string)}
	for _, v := range volumes {
		base := strings.Map(func(r rune) rune {
			if unicode.IsControl(r) || r == '/' || r == '\\' || r == ':' {
				return '-'
			}
			return r
		}, v.Name)
		base = strings.TrimLeft(base, ". ")
		if base == "" {
			base = "Drive"
		}
		name := base
		for n := 2; ; n++ {
			key := foldPath(name)
			if !s.protocols.reserved[key] && key != foldPath(homeName) && !mountDriveID(key) && drives.byName[key] == "" {
				drives.byID[v.ID] = name
				drives.byName[key] = v.ID
				break
			}
			suffix := " (" + strconv.Itoa(n) + ")"
			for len(base)+len(suffix) > 255 {
				_, size := utf8.DecodeLastRuneInString(base)
				base = base[:len(base)-size]
			}
			name = base + suffix
		}
	}
	s.protocols.drives = drives
}

// The caller holds rootsMu and has already opened this account's home.
func (s *Server) mountDrives(u user) mountDrives {
	drives := s.protocols.drives
	if u.home != nil {
		drives.home = u.home.ID
	}
	return drives
}

func (s *Server) davPaths(uid string) mountDrives {
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	drives := s.protocols.drives
	scanOptional(s.db.QueryRow("SELECT vid FROM homes WHERE uid=?", uid), &drives.home)
	return drives
}

func (drives mountDrives) name(id string) string {
	if id == drives.home {
		return homeName
	}
	name := drives.byID[id]
	require(name != "", 409, "Drive list changed. Try again.")
	return name
}

func (drives mountDrives) id(drive string) string {
	if drive == "" || mountDriveID(drive) {
		return drive
	}
	key := foldPath(drive)
	id := drives.byName[key]
	if key == foldPath(homeName) {
		id = drives.home
	}
	require(id != "", 403, "Permission denied")
	return id
}

// Keep DAV resource tags and persistent locks in the ID namespace.
func (drives mountDrives) resolve(name string) string {
	first, _, _ := strings.Cut(name[1:], "/")
	id := drives.id(first)
	if id == first {
		return name
	}
	return "/" + id + name[1+len(first):]
}
