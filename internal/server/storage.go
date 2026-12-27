package server

import (
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

const volumeMarker = ".lunaris-volume"

// Keep the file itself around. Unlinking a locked file lets a second
// instance lock a new inode while the first is still shutting down.
func (s *Server) lockData() {
	f, err := os.OpenFile(filepath.Join(s.Config.Data, "lunaris.lock"), os.O_RDWR|os.O_CREATE, 0600)
	check(err)
	s.instance = f
	for {
		err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err != syscall.EINTR {
			break
		}
	}
	require(!errors.Is(err, syscall.EWOULDBLOCK), 409, "Another Lunaris instance is using this data directory")
	check(err)
}

func readMarker(root *os.Root) (string, error) {
	st, e := root.Lstat(volumeMarker)
	if e != nil {
		return "", e
	}
	if !st.Mode().IsRegular() || st.Size() != 48 {
		return "", fs.ErrInvalid
	}
	f, e := root.Open(volumeMarker)
	if e != nil {
		return "", e
	}
	defer f.Close()
	var b [48]byte
	if _, e = io.ReadFull(f, b[:]); e != nil {
		return "", e
	}
	_, e = hex.DecodeString(string(b[:]))
	return string(b[:]), e
}

// A path can still exist when the underlying mount has disappeared.
// Confirm both that the handle still names the current root and that its
// persistent marker matches. An existing pin is never silently replaced.
func mounted(root *os.Root, location, expected string) bool {
	if root == nil || root.Name() != location || expected == "" {
		return false
	}
	st, e := root.Lstat(".")
	if e != nil {
		return false
	}
	live, e := os.Lstat(location)
	if e != nil || !os.SameFile(st, live) {
		return false
	}
	actual, e := readMarker(root)
	return e == nil && actual == expected
}

func (s *Server) marker(location string) string {
	var key string
	err := s.db.QueryRow("SELECT marker FROM storage_markers WHERE location=?", location).Scan(&key)
	if err != sql.ErrNoRows {
		check(err)
	}
	return key
}

func (s *Server) rootMarker(root *os.Root, explicit bool) string {
	location := root.Name()
	if key := s.marker(location); key != "" {
		require(mounted(root, location, key), 409, "Storage marker missing or changed. Reconnect the original drive.")
		return key
	}
	// Never enroll an empty mount point on unattended upgrade. The
	// administrator can explicitly reconnect a genuinely empty legacy drive.
	marker, e := readMarker(root)
	if errors.Is(e, fs.ErrNotExist) {
		if !explicit {
			dir, err := root.Open(".")
			check(err)
			names, err := dir.Readdirnames(1)
			dir.Close()
			require(err == nil && len(names) == 1, 409, "Verify the empty legacy drive and reconnect it")
		}
		marker = token()
		f, err := root.OpenFile(volumeMarker, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		require(err == nil, 409, "Cannot create the storage marker. Check drive permissions.")
		defer f.Close()
		_, err = f.WriteString(marker)
		check(err)
		check(f.Sync())
		check(f.Close())
		dir, err := root.Open(".")
		check(err)
		defer dir.Close()
		check(dir.Sync())
	} else {
		require(e == nil, 409, "Invalid storage marker")
	}
	require(mounted(root, location, marker), 409, "Drive changed while connecting")
	return marker
}

func storeMarker(db executor, root *os.Root, marker string) {
	run(db, "INSERT INTO storage_markers(location,marker) VALUES(?,?) ON CONFLICT(location) DO NOTHING", root.Name(), marker)
}

// The private base outlives the drive that originally supplied it.
func homeBaseReady(base, marker string) bool {
	if base == "" {
		return false
	}
	root, e := os.OpenRoot(base)
	if e != nil {
		return false
	}
	defer root.Close()
	st, e := root.Lstat(personalDir)
	return e == nil && st.IsDir() && mounted(root, base, marker)
}
