package server

import (
	"net/http"
	"strings"
	"time"
)

// The administrator sees counts only. Folder names from private homes
// never become part of the shared administration feed.
type thumbnailScope struct{ Volume, Path string }
type thumbnailProgress struct {
	State    string `json:"state"`
	Checked  int64  `json:"checked"`
	Total    int64  `json:"total"`
	Failed   int64  `json:"failed"`
	Started  int64  `json:"started"`
	Finished int64  `json:"finished"`
	Manual   bool   `json:"manual"`
}

var thumbnailFilter = ` FROM file_index WHERE vid=? AND dir=0 AND suspect=0
 AND ((size BETWEEN 1 AND 67108864 AND lower(ext) IN ('.png','.gif','.jpg','.jpeg','.webp'))
 OR (size BETWEEN 1 AND 268435456 AND lower(ext) IN ('` + strings.ReplaceAll(rawExtensions, " ", "','") + `')))
 AND (?='' OR instr(path,?||'/')=1)`

func (s *Server) thumbnailJob(w http.ResponseWriter, r *http.Request, u user) {
	require(u.Admin, 403, "Administrator required")
	c := s.media.disk
	require(c != nil, 503, "Thumbnail cache unavailable")
	var in struct {
		Volume, Path string
		Stop         bool
	}
	decode(r, &in)
	valid(in.Path)
	require(in.Path == "" || in.Volume != "", 400, "Choose a drive for this folder")
	if in.Volume != "" {
		v := s.access(u, in.Volume, List|Read)
		require(v.inspect(in.Path, false).IsDir(), 400, "Choose a folder")
	}
	status := func() object {
		c.mu.Lock()
		defer c.mu.Unlock()
		if in.Stop {
			c.stopScan()
		} else {
			require(c.limit > 0, 409, "Enable disk caching first")
			require(c.used+(128<<10) <= c.limit && len(c.files)+2 <= maxThumbnails, 409, "Increase the cache limit or clear cached thumbnails first")
			require(c.writable(), 409, "Cache writes paused. Check disk space and permissions.")
			select {
			case c.manual <- thumbnailScope{in.Volume, in.Path}:
			default:
				fail(409, "A thumbnail scan is already queued")
			}
		}
		return c.status()
	}()
	respond(w, status)
}

// These channels hold at most one request.
func discardPending[T any](ch <-chan T) {
	select {
	case <-ch:
	default:
	}
}

// Called with mu held. A stale worker can finish decoding but never publish.
func (c *thumbnailCache) stopScan() {
	c.generation.Add(1)
	if c.stopPass != nil {
		c.stopPass()
	}
	discardPending(c.manual)
	discardPending(c.priority)
	discardPending(c.scan)
	discardPending(c.rescan)
	if c.progress.State == "running" {
		c.progress.State = "stopped"
		c.progress.Finished = now()
	}
}

func (c *thumbnailCache) finishScan(generation uint64, success bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if generation != c.generation.Load() {
		return
	}
	p := &c.progress
	p.Finished = now()
	switch {
	case !success:
		p.State = "failed"
	case p.Checked >= p.Total:
		p.State = "done"
	case time.Now().Before(c.retry):
		p.State = "paused"
	case len(c.manual) > 0:
		p.State = "stopped"
	case c.used+(128<<10) > c.limit || len(c.files)+2 > maxThumbnails:
		p.State = "full"
	default:
		p.State = "incomplete"
	}
}
