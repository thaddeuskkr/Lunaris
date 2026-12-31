package server

import (
	"bytes"
	"container/list"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	gridSide       = 320
	maxThumbnail   = 1 << 20
	maxRawPreview  = 6 << 20
	rawCachePrefix = "raw-"
	maxThumbnails  = 100_000
)

// Disposable derivatives live outside the main DB and every volume. Only
// opaque keys are used as filenames. The data directory lock gives this
// process exclusive ownership of the cache, including its staging file.
type thumbnailCache struct {
	log          *slog.Logger
	root         *os.Root
	mu           sync.Mutex
	files        map[string]*list.Element
	order        list.List
	used, limit  int64
	rawPreviews  int
	generation   atomic.Uint64
	hits, misses atomic.Int64
	progress     thumbnailProgress
	stopPass     context.CancelFunc
	manual       chan thumbnailScope
	retry        time.Time
	scan         chan map[string]bool
	rescan       chan struct{}
	priority     chan thumbnailPage
}

type thumbnailFile struct {
	key      string
	size     int64
	modified time.Time
}

func (s *Server) openThumbnails() *thumbnailCache {
	cache, err := newThumbnailCache(s.Config.Data, s.settings.Load().ThumbnailCacheMB<<20)
	if err != nil {
		s.Logger().Warn("Thumbnail cache unavailable, using memory only", "reason", logReason(err))
	} else {
		cache.log = s.Logger()
	}
	return cache
}

var errThumbnailPermissions = errors.New("thumbnails must be a private directory")

func newThumbnailCache(data string, limit int64) (*thumbnailCache, error) {
	dir := filepath.Join(data, "thumbnails")
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, err
	}
	st, err := os.Lstat(dir)
	if err != nil || !st.IsDir() || st.Mode().Perm()&0077 != 0 {
		return nil, errThumbnailPermissions
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	c := &thumbnailCache{
		log: slog.Default(), root: root, limit: limit, files: make(map[string]*list.Element),
		manual: make(chan thumbnailScope, 1), scan: make(chan map[string]bool, 1), rescan: make(chan struct{}, 1), priority: make(chan thumbnailPage, 1),
	}
	if err = c.restore(); err != nil {
		root.Close()
		return nil, err
	}
	return c, nil
}

// Count full 4 KiB blocks, including the checksum. A second entry cap
// bounds the in-memory directory even on very large installations.
func thumbnailCost(size int64) int64 { return (size + 4095) &^ 4095 }

func (c *thumbnailCache) restore() error {
	dir, err := c.root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	_ = c.root.Remove(".pending")
	var files []thumbnailFile
	for {
		batch, err := dir.ReadDir(256)
		for _, entry := range batch {
			key, ok := strings.CutSuffix(entry.Name(), ".thumb")
			hash := strings.TrimPrefix(key, rawCachePrefix)
			if !ok || !entry.Type().IsRegular() || !validHex(hash, sha256.Size) {
				continue
			}
			info, e := entry.Info()
			if e != nil {
				return e
			}
			if !validThumbnailFile(info) {
				if e = c.root.Remove(entry.Name()); e != nil {
					return e
				}
				continue
			}
			files = append(files, thumbnailFile{key, info.Size(), info.ModTime()})
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	slices.SortFunc(files, func(a, b thumbnailFile) int { return a.modified.Compare(b.modified) })
	for _, f := range files {
		c.add(f)
	}
	if c.limit == 0 {
		return nil // Keep disabled caches measurable and explicitly clearable.
	}
	return c.makeRoom(0)
}

func thumbnailLimit(key string) int {
	if strings.HasPrefix(key, rawCachePrefix) {
		return maxRawPreview
	}
	return maxThumbnail
}

func validThumbnailFile(st fs.FileInfo) bool {
	return st.Mode().IsRegular() && st.Mode().Perm()&0077 == 0 && st.Sys().(*syscall.Stat_t).Nlink == 1 &&
		st.Size() > sha256.Size && st.Size() <= int64(thumbnailLimit(st.Name())+sha256.Size)
}

func (c *thumbnailCache) add(f thumbnailFile) {
	c.files[f.key] = c.order.PushFront(f)
	c.used += thumbnailCost(f.size)
	if strings.HasPrefix(f.key, rawCachePrefix) {
		c.rawPreviews++
	}
}

func (c *thumbnailCache) remove(e *list.Element) error {
	f := e.Value.(thumbnailFile)
	if err := c.root.Remove(f.key + ".thumb"); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	c.used -= thumbnailCost(f.size)
	if strings.HasPrefix(f.key, rawCachePrefix) {
		c.rawPreviews--
	}
	delete(c.files, f.key)
	c.order.Remove(e)
	return nil
}

func (c *thumbnailCache) makeRoom(extra int64) error {
	for c.used+extra > c.limit || len(c.files) > maxThumbnails || (extra > 0 && len(c.files) == maxThumbnails) {
		if err := c.remove(c.order.Back()); err != nil {
			return err
		}
	}
	return nil
}

// A truncated file or a valid thumbnail placed under the wrong key is
// a cache miss. Guard the read even if the directory changed since startup.
func (c *thumbnailCache) read(key string) []byte {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.limit == 0 {
		return nil
	}
	entry := c.files[key]
	if entry == nil {
		return nil
	}
	name := key + ".thumb"
	if st, err := c.root.Lstat(name); err == nil && validThumbnailFile(st) {
		if f, err := c.root.Open(name); err == nil {
			buf := make([]byte, st.Size())
			_, err = io.ReadFull(f, buf)
			f.Close()
			data := buf[sha256.Size:]
			if err == nil && bytes.Equal(buf[:sha256.Size], thumbnailChecksum(key, data)) {
				c.order.MoveToFront(entry)
				return data
			}
		}
	}
	_ = c.remove(entry)
	return nil
}

func thumbnailChecksum(key string, data []byte) []byte {
	h := sha256.New()
	h.Write([]byte(key))
	h.Write(data)
	return h.Sum(nil)
}

func (c *thumbnailCache) writable() bool {
	if time.Now().Before(c.retry) {
		return false
	}
	var st syscall.Statfs_t
	if syscall.Statfs(c.root.Name(), &st) != nil || int64(st.Bavail)*int64(st.Bsize) < 256<<20 {
		c.retry = time.Now().Add(time.Minute)
		return false
	}
	return true
}

func (c *thumbnailCache) store(key string, data []byte, background bool, generation uint64) {
	if c == nil || len(data) == 0 || len(data) > thumbnailLimit(key) {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	size := int64(len(data) + sha256.Size)
	extra := thumbnailCost(size)
	if generation != c.generation.Load() || extra > c.limit || c.files[key] != nil || !c.writable() {
		return
	}
	// A scan must never cycle a library larger than the budget through
	// the cache on each pass. Only interactive reads can evict other files.
	if background && (c.used+extra > c.limit || len(c.files) >= maxThumbnails) {
		return
	}
	if err := c.write(key, data, extra); err != nil {
		c.retry = time.Now().Add(time.Minute)
		c.log.Warn("Thumbnail cache write paused", "reason", logReason(err))
		return
	}
	c.add(thumbnailFile{key, size, time.Now()})
}

func (c *thumbnailCache) write(key string, data []byte, extra int64) error {
	if err := c.makeRoom(extra); err != nil {
		return err
	}
	f, err := c.root.OpenFile(".pending", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer c.root.Remove(".pending")
	if _, err = f.Write(thumbnailChecksum(key, data)); err == nil {
		_, err = f.Write(data)
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return c.root.Rename(".pending", key+".thumb")
}

// Existing entries stay accessible to the administrator when caching is off.
// A higher limit lets the worker resume directly from last drive inventories.
func (c *thumbnailCache) resize(limit int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	before := c.limit
	c.limit = limit
	if limit == 0 {
		c.stopScan()
		return
	}
	if err := c.makeRoom(0); err != nil {
		c.log.Warn("Could not trim thumbnail cache", "reason", logReason(err))
		c.retry = time.Now().Add(time.Minute)
		return
	}
	if limit > before {
		signalIndex(c.rescan)
	}
}

// The status is aggregate only. Even admins do not receive paths, keys or
// individual thumbnails from other accounts' private storage.
func (c *thumbnailCache) status() object {
	return object{"available": true, "limit": c.limit, "used": c.used, "entries": len(c.files), "rawPreviews": c.rawPreviews, "paused": time.Now().Before(c.retry),
		"hits": c.hits.Load(), "misses": c.misses.Load(), "job": c.progress, "queued": len(c.manual) + len(c.scan) + len(c.rescan) + len(c.priority)}
}

func (s *Server) thumbnailCacheStatus(w http.ResponseWriter, r *http.Request, u user) {
	require(u.Admin, 403, "Administrator required")
	c := s.media.disk
	if c == nil {
		respond(w, object{"available": false, "limit": s.settings.Load().ThumbnailCacheMB << 20})
		return
	}
	c.mu.Lock()
	status := c.status()
	c.mu.Unlock()
	respond(w, status)
}

func (s *Server) clearThumbnailCache(w http.ResponseWriter, r *http.Request, u user) {
	require(u.Admin, 403, "Administrator required")
	require(s.media.disk != nil, 503, "Thumbnail cache unavailable")
	status, err := s.media.clearThumbnails()
	if err != nil {
		s.Logger().Error("Could not clear thumbnail cache", "reason", logReason(err))
		fail(500, "Could not clear every thumbnail. Check the server's cache directory permissions and try again.")
	}
	s.audit(u.ID, "Clear thumbnail cache", "")
	respond(w, status)
}

func (m *mediaService) clearThumbnails() (object, error) {
	c := m.disk
	c.mu.Lock()
	defer c.mu.Unlock()
	// Discard queued work and prevent decodes already underway from
	// repopulating either cache after this request returns.
	c.stopScan()
	c.progress = thumbnailProgress{}
	c.hits.Store(0)
	c.misses.Store(0)
	m.mu.Lock()
	for key, e := range m.cache {
		item := e.Value.(mediaPreview)
		if item.thumbnail {
			delete(m.cache, key)
			m.order.Remove(e)
			m.bytes -= cap(item.data)
		}
	}
	m.mu.Unlock()
	for c.order.Len() > 0 {
		if err := c.remove(c.order.Back()); err != nil {
			return nil, err
		}
	}
	c.retry = time.Time{}
	return c.status(), nil
}
