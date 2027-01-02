package server

import (
	"container/list"
	"database/sql"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

const finderMaxSize = 16 << 20

type FinderMetadataSettings struct {
	LimitMiB   int64
	ExpiryDays int
}

func (p FinderMetadataSettings) validate() {
	require(p.LimitMiB >= 1 && p.LimitMiB <= 1<<20, 400, "Finder metadata limit must be 1–1,048,576 MiB")
	require(p.ExpiryDays >= 0 && p.ExpiryDays <= 3650, 400, "Finder metadata expiry must be 0–3650 days")
}

// Only the index lives in memory. Like the thumbnail cache, the private
// directory is covered by Lunaris's exclusive lock on the data directory.
// Published entries and their locks are protected by Server.mu.
type finderStore struct {
	root  *os.Root
	files map[string]*finderFile
	order list.List // oldest save first
	used  int64
}

type finderFile struct {
	key   string
	info  mountInfo
	order *list.Element
}

func (f *finderFile) lockKey() string { return "finder:" + f.key }

func finderCost(size int64) int64 {
	return (max(1, size) + 4095) &^ 4095
}

func validFinderFile(st fs.FileInfo) bool {
	return st.Mode().IsRegular() && st.Mode().Perm()&0077 == 0 &&
		st.Sys().(*syscall.Stat_t).Nlink == 1 && st.Size() <= finderMaxSize
}

func openFinderStore(data string) (*finderStore, error) {
	dir := filepath.Join(data, "finder")
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, err
	}
	st, err := os.Lstat(dir)
	if err != nil || !st.IsDir() || st.Mode().Perm()&0077 != 0 {
		return nil, errors.New("finder must be a private directory")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	c := &finderStore{root: root, files: make(map[string]*finderFile)}
	if err := c.restore(); err != nil {
		root.Close()
		return nil, err
	}
	return c, nil
}

func (c *finderStore) restore() error {
	dir, err := c.root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	var files []*finderFile
	for {
		batch, err := dir.ReadDir(256)
		for _, entry := range batch {
			name := entry.Name()
			if id, ok := strings.CutSuffix(name, ".pending"); ok && validHex(id, 24) && entry.Type().IsRegular() {
				if e := c.root.Remove(name); e != nil {
					return e
				}
				continue
			}
			key, ok := strings.CutSuffix(name, ".view")
			if !ok || !validHex(key, 32) {
				continue
			}
			st, e := entry.Info()
			if e != nil {
				return e
			}
			if validFinderFile(st) {
				files = append(files, finderRecord(key, st))
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	slices.SortFunc(files, func(a, b *finderFile) int { return a.info.mtime.Compare(b.info.mtime) })
	for _, f := range files {
		c.add(f)
	}
	return nil
}

func finderRecord(key string, st fs.FileInfo) *finderFile {
	return &finderFile{key: key, info: mountInfo{size: st.Size(), mtime: st.ModTime(), mode: 0600, etag: davETag(st)}}
}

func (c *finderStore) add(f *finderFile) {
	c.used += finderCost(f.info.size)
	c.files[f.key] = f
	f.order = c.order.PushBack(f)
}

func (c *finderStore) forget(f *finderFile) {
	c.used -= finderCost(f.info.size)
	c.order.Remove(f.order)
	delete(c.files, f.key)
}

func (c *finderStore) remove(f *finderFile) {
	if err := c.root.Remove(f.key + ".view"); !errors.Is(err, fs.ErrNotExist) {
		check(err)
	}
	c.forget(f)
}

// The periodic sweep and a settings change both use the latest committed
// policy. Locked views may temporarily exceed a newly lowered limit.
func (s *Server) trimFinderMetadata() {
	if store := s.protocols.finder; store != nil {
		s.maintain("Finder metadata", func() {
			store.trim(s.settings.Load().FinderMetadata, s.activeDAVLocks(), nil, 0)
		})
	}
}

// Preserve the existing destination until rename succeeds. Never evict a
// file while WebDAVFS is holding it open for a save.
func (c *finderStore) trim(policy FinderMetadataSettings, locks davLocks, replacing *finderFile, extra int64) {
	at := time.Now()
	lifetime := time.Duration(policy.ExpiryDays) * 24 * time.Hour
	for e := c.order.Front(); e != nil; {
		f := e.Value.(*finderFile)
		if c.used+extra <= policy.LimitMiB<<20 && (lifetime == 0 || at.Sub(f.info.mtime) < lifetime) {
			break
		}
		e = e.Next()
		if f != replacing && !at.Before(locks[f.lockKey()].until) {
			c.remove(f)
		}
	}
}

func (c *finderStore) publish(tmp string, f, previous *finderFile, locks davLocks, policy FinderMetadataSettings) {
	extra := finderCost(f.info.size)
	// A single oversized save cannot fit even if every other view is evicted.
	require(extra <= policy.LimitMiB<<20, 507, "File exceeds the Finder metadata storage limit")
	if previous != nil {
		extra -= finderCost(previous.info.size)
	}
	c.trim(policy, locks, previous, extra)
	require(c.used+extra <= policy.LimitMiB<<20, 507, "Finder metadata storage is full")
	check(c.root.Rename(tmp, f.key+".view"))
	if previous != nil {
		c.forget(previous)
	}
	c.add(f)
	dir := checked(c.root.Open("."))
	defer dir.Close()
	check(dir.Sync())
}

func (c *finderStore) open(f *finderFile) *os.File {
	name := f.key + ".view"
	st := checked(c.root.Lstat(name))
	require(validFinderFile(st) && davETag(st) == f.info.etag, 409, "Finder metadata changed")
	file := checked(c.root.Open(name))
	opened, err := file.Stat()
	if err != nil || !os.SameFile(st, opened) {
		file.Close()
		fail(409, "Finder metadata changed")
	}
	return file
}

// The folder ID follows a Lunaris rename and is retired on deletion. The
// filesystem identity also distinguishes an externally replaced directory.
func (s *Server) finderKey(uid string, v volume, p string, dir fs.FileInfo, create bool) string {
	var id string
	if !scanOptional(s.db.QueryRow("SELECT id FROM files WHERE vid=? AND path=?", v.ID, parent(p)), &id) {
		if !create {
			return ""
		}
		s.tx(func(t *sql.Tx) { id = fileID(t, v.ID, parent(p)) })
	}
	return digest(strings.Join([]string{uid, v.ID, id, linkIdentity(dir), path.Base(p)}, "\x00"))
}
