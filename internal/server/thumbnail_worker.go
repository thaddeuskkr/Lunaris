package server

import (
	"context"
	"log"
	"os"
	"path"
	"strings"
	"sync"
	"time"
)

type thumbnailPage struct {
	vid   string
	paths []string
}

// The built-in decoders can run speculatively, including the isolated
// sensor decoder. Optional external tools stay on demand.
func nativePhoto(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp":
		return true
	}
	return isRaw(name)
}

// The most recently displayed page gets priority over the library scan.
// Never block the listing or retain a request, user, or open volume.
func (c *thumbnailCache) prioritize(vid string, items []item) {
	if c == nil {
		return
	}
	page := thumbnailPage{vid: vid}
	for _, it := range items {
		if !it.Dir && it.Size > 0 && it.Size <= 256<<20 && it.Rights&(List|Read) == List|Read && nativePhoto(it.Path) {
			page.paths = append(page.paths, it.Path)
		}
	}
	if len(page.paths) == 0 {
		return
	}
	select {
	case <-c.priority:
	default:
	}
	select {
	case c.priority <- page:
	default:
	}
}

func (c *thumbnailCache) room(generation uint64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.manual) == 0 && generation == c.generation.Load() && c.used+(128<<10) <= c.limit && len(c.files)+2 <= maxThumbnails && !time.Now().Before(c.retry)
}

func (s *Server) startThumbnails(ctx context.Context) {
	c := s.media.disk
	if c == nil {
		return
	}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		for ctx.Err() == nil {
			select {
			case <-ctx.Done():
				return
			case scope := <-c.manual:
				s.thumbnailPass(ctx, thumbnailPage{}, map[string]bool{scope.Volume: true}, &scope)
			case page := <-c.priority:
				s.thumbnailPass(ctx, page, nil, nil)
			case drives := <-c.scan:
				s.thumbnailPass(ctx, thumbnailPage{}, drives, nil)
			case <-c.rescan:
				s.thumbnailPass(ctx, thumbnailPage{}, map[string]bool{"": true}, nil)
			}
		}
	}()
}

// The inventory and integrity workers never wait for photo decoding. Use
// bounded batches even for existing installations with a complete index.
func (s *Server) thumbnailPass(ctx context.Context, page thumbnailPage, drives map[string]bool, manual *thumbnailScope) {
	defer func() {
		if e := recover(); e != nil && ctx.Err() == nil {
			log.Printf("Thumbnail generation: %v", e)
		}
	}()
	c := s.media.disk
	generation := c.generation.Load()
	if !c.room(generation) {
		return
	}
	ctx, finish := c.beginPass(ctx, generation)
	defer finish()
	if page.vid != "" {
		s.warmPage(ctx, page, true, generation, false)
		return
	}
	prefix := ""
	if manual != nil {
		prefix = manual.Path
	}
	var vids []string
	var total int64
	for _, drive := range s.rows(indexVolumes) {
		vid := drive["id"].(string)
		if drives[""] || drives[vid] {
			vids = append(vids, vid)
			var n int64
			check(s.db.QueryRow("SELECT count(*)"+thumbnailFilter, vid, prefix, prefix).Scan(&n))
			total += n
		}
	}
	c.mu.Lock()
	if generation != c.generation.Load() {
		c.mu.Unlock()
		return
	}
	c.progress = thumbnailProgress{State: "running", Started: now(), Total: total, Manual: manual != nil}
	c.mu.Unlock()
	success := false
	defer func() {
		c.finishScan(generation, success)
		if manual == nil && len(c.manual) > 0 && generation == c.generation.Load() {
			signalIndex(c.rescan)
		}
	}()
	for _, vid := range vids {
		after := ""
		for ctx.Err() == nil && c.room(generation) {
			rows := s.rows("SELECT path"+thumbnailFilter+" AND path>? ORDER BY path LIMIT 64", vid, prefix, prefix, after)
			if len(rows) == 0 {
				break
			}
			batch := thumbnailPage{vid: vid}
			for _, row := range rows {
				after = row["path"].(string)
				batch.paths = append(batch.paths, after)
			}
			if !s.warmPage(ctx, batch, false, generation, manual != nil) {
				break
			}
		}
	}
	success = true
}

// The single scan coordinator owns this cancellation for the entire pass,
// including concurrent RAW decoders, pending work and nested priority pages.
func (c *thumbnailCache) beginPass(ctx context.Context, generation uint64) (context.Context, func()) {
	ctx, cancel := context.WithCancel(ctx)
	c.mu.Lock()
	if generation != c.generation.Load() {
		cancel()
	} else {
		c.stopPass = cancel
	}
	c.mu.Unlock()
	return ctx, func() {
		cancel()
		c.mu.Lock()
		c.stopPass = nil
		c.mu.Unlock()
	}
}

func (s *Server) warmPage(ctx context.Context, page thumbnailPage, priority bool, generation uint64, repair bool) bool {
	rows := s.rows(indexVolumes+" AND v.id=?", page.vid)
	if len(rows) == 0 {
		return false
	}
	root := s.indexRoot(rows[0])
	if root == nil {
		return false
	}
	defer root.Close()
	c := s.media.disk
	// Keep open roots pinned until every job has exited. Limit queued work
	// as well as active renders, even when a page contains thousands of RAWs.
	var group sync.WaitGroup
	defer group.Wait()
	pending := make(chan struct{}, maxRawConcurrency)
	warm := func(name string) {
		ok := s.media.warmPhoto(ctx, root, page.vid, name, generation, repair)
		if !priority {
			c.mu.Lock()
			if generation == c.generation.Load() {
				c.progress.Checked++
				if !ok {
					c.progress.Failed++
				}
			}
			c.mu.Unlock()
		}
	}
	for _, name := range page.paths {
		if ctx.Err() != nil || !c.room(generation) {
			return false
		}
		if priority && len(c.priority) > 0 {
			return false
		}
		if !priority {
			select {
			case next := <-c.priority:
				s.warmPage(ctx, next, true, generation, false)
			default:
			}
		}
		if !isRaw(name) {
			warm(name)
			continue
		}
		select {
		case <-ctx.Done():
			return false
		case pending <- struct{}{}:
		}
		group.Add(1)
		go func() {
			defer group.Done()
			defer func() {
				<-pending
				if e := recover(); e != nil && ctx.Err() == nil {
					log.Printf("RAW thumbnail generation: %v", e)
				}
			}()
			warm(name)
		}()
	}
	return true
}

func (c *thumbnailCache) has(keys ...string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, key := range keys {
		if c.files[key] == nil {
			return false
		}
	}
	return true
}

func (m *mediaService) warmPhoto(ctx context.Context, root *os.Root, vid, name string, generation uint64, repair bool) bool {
	st, err := sharedFile(root, name)
	if err != nil || st == nil || st.Size() <= 0 || st.Size() > 256<<20 {
		return false
	}
	identity := mediaIdentity(st)
	grid := thumbnailKey(vid, name, identity, gridSide)
	icon := thumbnailKey(vid, name, identity, iconSide)
	if repair {
		// Probe both checksums. Reading drops a missing or corrupt entry.
		m.disk.read(grid)
		m.disk.read(icon)
	}
	if m.disk.has(grid, icon) && !(repair && isRaw(name)) {
		return true
	}

	in := m.photoInput(nil, name, st, vid, root, name)
	in.generation, in.background = generation, true
	if in.viewerKey != "" {
		var release func()
		in.limits, release = m.raw.acquire(ctx, in.viewerKey, true)
		if release == nil {
			return false
		}
		defer release()
		if ctx.Err() != nil || !m.disk.room(generation) {
			return false
		}
		if !repair && m.disk.has(grid, icon) {
			return true
		}
	} else {
		// Wait for interactive work before borrowing a regular preview slot.
		slots := m.previews
		for len(slots) > 0 {
			if generation != m.disk.generation.Load() {
				return false
			}
			select {
			case <-ctx.Done():
				return false
			case <-time.After(50 * time.Millisecond):
			}
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		case <-ctx.Done():
			return false
		default:
			return false
		}
	}
	f, err := root.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !opened.Mode().IsRegular() || mediaIdentity(opened) != identity {
		return false
	}
	in.f = f
	source := m.photo(ctx, in)
	if source == nil || source.format == "" {
		return false
	}
	// Publish the smaller thumbnail immediately. Readers requesting an
	// embedded icon need not wait for the full JPEG decode.
	render := func(key string, side int) bool {
		// Holding the RAW viewer key excludes another renderer for this file. A
		// queued foreground request may already own the key, so publish
		// both sizes for it without taking a second claim.
		if in.viewerKey == "" {
			release, _ := m.claim(key)
			if release == nil {
				return false
			}
			defer release()
		}
		if m.disk.has(key) {
			return true
		}
		data := source.render(ctx, side)
		if len(data) == 0 || ctx.Err() != nil {
			return false
		}
		after, err := sharedFile(root, name)
		if err != nil || after == nil || mediaIdentity(after) != identity {
			return false
		}
		m.disk.store(key, data, true, generation)
		return true
	}
	if render(icon, iconSide) && generation == m.disk.generation.Load() {
		render(grid, gridSide)
	}
	return m.disk.has(grid, icon) && (source.format != "developed" || m.disk.has(in.viewerKey))
}
