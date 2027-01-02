package server

import (
	"bytes"
	"container/list"
	"context"
	"encoding/json"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
)

// Discover helpers only on the server's PATH. Do not let a volume, upload or API
// setting select an executable, its arguments or its working directory.
type mediaService struct {
	ffmpeg, ffprobe, exiftool string
	conversion                bool
	previews, streams         chan struct{}
	raw                       rawPool
	mu                        sync.Mutex
	cache                     map[string]*list.Element
	rendering                 map[string]chan struct{}
	disk                      *thumbnailCache
	order                     list.List
	bytes                     int
}

type mediaPreview struct {
	key       string
	data      []byte
	thumbnail bool
}

func (s *Server) mediaRoutes() {
	m := &s.media
	m.previews = make(chan struct{}, 2)
	m.raw.configure(s.settings.Load().RAWPreviews)
	m.streams = make(chan struct{}, 2)
	m.cache = make(map[string]*list.Element)
	m.rendering = make(map[string]chan struct{})
	m.disk = s.openThumbnails()
	s.route("GET /api/v1/admin/thumbnail-cache", s.thumbnailCacheStatus)
	s.storageRoute("POST /api/v1/admin/thumbnail-cache", s.thumbnailJob)
	s.route("DELETE /api/v1/admin/thumbnail-cache", s.clearThumbnailCache)
	tools, set := os.LookupEnv("LUNARIS_MEDIA_TOOLS")
	if !set || flagEnabled(tools) {
		for name, tool := range map[string]*string{"ffmpeg": &m.ffmpeg, "ffprobe": &m.ffprobe, "exiftool": &m.exiftool} {
			if p, err := exec.LookPath(name); err == nil && filepath.IsAbs(p) {
				*tool = p
			}
		}
		m.checkCodecs()
	}
	s.photoIndex()
	s.storageRoute("PUT /api/v1/photos", s.markFiles)
	s.storageRoute("GET /api/v1/files/{id}/playlist", s.playlist)
	for _, action := range []string{"metadata", "histogram", "thumbnail", "waveform", "stream"} {
		s.storageRoute("GET /api/v1/files/{id}/"+action, func(w http.ResponseWriter, r *http.Request, u user) {
			s.serveMedia(w, r, u, action)
		})
	}
}

func mediaType(name string) string {
	ext := strings.ToLower(path.Ext(name))
	switch ext {
	case ".jpeg", ".jpg", ".png", ".gif", ".webp", ".avif", ".tif", ".tiff", ".heic", ".heif":
		return "image"
	case ".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mpg", ".mpeg", ".wmv", ".m2ts", ".mts":
		return "video"
	case ".wav", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".wma", ".aiff", ".aif":
		return "audio"
	}
	if rawSuffixes[ext] {
		return "image"
	}
	return ""
}

// Both bytes and entry count are bounded. Every hit is downstream of the
// live ACL and stat checks, including hits on the persistent thumbnail cache.
func (m *mediaService) cached(key string) []byte {
	m.mu.Lock()
	defer m.mu.Unlock()
	if e := m.cache[key]; e != nil {
		m.order.MoveToFront(e)
		return e.Value.(mediaPreview).data
	}
	return nil
}

func (m *mediaService) remember(key string, data []byte, disk *thumbnailCache, generation uint64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cache[key] != nil || (disk != nil && generation != disk.generation.Load()) {
		return
	}
	m.cache[key] = m.order.PushFront(mediaPreview{key, data, disk != nil})
	m.bytes += cap(data)
	for m.bytes > 48<<20 || len(m.cache) > 4096 {
		item := m.order.Remove(m.order.Back()).(mediaPreview)
		delete(m.cache, item.key)
		m.bytes -= cap(item.data)
	}
}

// Include ctime so an in-place edit that restores the old size and mtime
// cannot revive a stale derivative after a restart.
func mediaIdentity(st fs.FileInfo) string {
	return linkIdentity(st) + ":" + strconv.FormatInt(thumbnailChangeTime(st.Sys().(*syscall.Stat_t)), 10)
}

func thumbnailKey(vid, path, identity string, side int) string {
	key := digest("thumb-v1\x00" + vid + "\x00" + path + "\x00" + identity + ":" + strconv.Itoa(side))
	if side == viewerSide && isRaw(path) {
		return rawCachePrefix + key
	}
	return key
}

// Share work between the background worker and concurrent requests. Waiters
// recheck the cache in case the original request was cancelled.
func (m *mediaService) claim(key string) (func(), <-chan struct{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if pending := m.rendering[key]; pending != nil {
		return nil, pending
	}
	done := make(chan struct{})
	m.rendering[key] = done
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		delete(m.rendering, key)
		close(done)
	}, nil
}

// Bound decoding, not response delivery. Disk hits bypass decoder slots.
func (m *mediaService) preview(ctx context.Context, key string, disk *thumbnailCache, render func() []byte) []byte {
	return m.loadPreview(ctx, key, disk, nil, render)
}

func (m *mediaService) loadPreview(ctx context.Context, key string, disk *thumbnailCache, in *photoInput, render func() []byte) []byte {
	var generation uint64
	hit := true
	if disk != nil {
		generation = disk.generation.Load()
		defer func() {
			if ctx.Err() == nil && generation == disk.generation.Load() {
				if hit {
					disk.hits.Add(1)
				} else {
					disk.misses.Add(1)
				}
			}
		}()
	}
	if data := m.cached(key); data != nil {
		return data
	}
	for {
		release, pending := m.claim(key)
		if release != nil {
			defer release()
			break
		}
		select {
		case <-ctx.Done():
			return nil
		case <-pending:
		}
	}
	if data := m.cached(key); data != nil {
		return data
	}
	if data := disk.read(key); data != nil {
		m.remember(key, data, disk, generation)
		return data
	}
	if in != nil && in.viewerKey != "" {
		var release func()
		in.limits, release = m.raw.acquire(ctx, in.viewerKey, false)
		if release == nil {
			return nil
		}
		defer release()
		// A warmup can finish while we wait for this RAW.
		if data := disk.read(key); data != nil {
			m.remember(key, data, disk, generation)
			return data
		}
	} else {
		select {
		case <-ctx.Done():
			return nil
		case m.previews <- struct{}{}:
		}
		defer func() { <-m.previews }()
	}
	if ctx.Err() != nil {
		return nil
	}
	hit = false
	data := render()
	if len(data) > 0 && ctx.Err() == nil {
		m.remember(key, data, disk, generation)
		disk.store(key, data, false, generation)
	}
	return data
}

func (s *Server) serveMedia(w http.ResponseWriter, r *http.Request, u user, action string) {
	id := r.PathValue("id")
	v, p, st := s.linkedItem(u, id, List|Read)
	s.serveMediaFile(w, r, v, p, st, action)
}
func (s *Server) serveMediaFile(w http.ResponseWriter, r *http.Request, v volume, p string, st fs.FileInfo, action string) {
	query := r.URL.Query()
	optional := action == "thumbnail" && query.Get("optional") == "1"
	if st.IsDir() && optional {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	kind := mediaType(p)
	require(st.Mode().IsRegular() && kind != "", 415, "No preview available")
	f, e := v.Root.Open(p)
	check(e)
	defer f.Close()
	before := mediaIdentity(st)
	verify := func() {
		current := checked(f.Stat())
		require(mediaIdentity(current) == before, 409, "File changed, try again")
	}
	verify()
	m := &s.media
	if action == "stream" {
		require(kind == "audio" || kind == "video", 415, "Choose an audio or video file")
		m.stream(w, r, f, kind == "audio" || query.Get("audio") == "1")
		return
	}
	mediaKey := func(action string) string {
		return digest(v.ID + "\x00" + p + "\x00" + before + ":" + action)
	}
	var key string
	var disk *thumbnailCache
	side := gridSide
	if query.Get("large") == "1" {
		side = viewerSide
		if action == "thumbnail" && isRaw(p) {
			disk = m.disk
		}
	} else if action == "thumbnail" {
		disk = m.disk
		if kind == "image" && query.Get("small") == "1" {
			side = iconSide
		}
	}
	if action == "thumbnail" {
		key = thumbnailKey(v.ID, p, before, side)
		if kind == "audio" {
			// Waveform-only thumbnails from earlier versions may already be cached.
			key = digest("audio-art:" + key)
		}
	} else {
		key = mediaKey(action)
	}
	var in photoInput
	if action == "thumbnail" || action == "histogram" {
		in = m.photoInput(f, p, st, v.ID, v.Root, p)
	}
	data := m.loadPreview(r.Context(), key, disk, &in, func() []byte {
		var data []byte
		switch action {
		case "metadata":
			data = s.mediaInfo(r.Context(), v, p, f, st)
		case "waveform":
			require(kind == "audio" || kind == "video", 415, "Choose an audio or video file")
			if peaks := m.peaks(r.Context(), f); len(peaks) > 0 {
				data, e = json.Marshal(object{"peaks": peaks})
				check(e)
			}
		case "histogram":
			require(kind == "image", 415, "Choose a photo")
			data = m.histogram(r.Context(), in)
		case "thumbnail":
			if kind == "audio" {
				if pic := readFLAC(f, nil); pic.size > 0 {
					data = resizePhoto(r.Context(), pic.read(f), 1, side)
					if len(data) > 0 {
						break
					}
				}
				if m.ffmpeg != "" && s.hasCover(r.Context(), v, p, f, st, mediaKey("metadata")) {
					data = m.externalImage(r.Context(), in, nil, side)
					break
				}
			}
			data = m.thumbnail(r.Context(), in, side)
		}
		if len(data) > 0 {
			verify()
		}
		return data
	})
	if r.Context().Err() != nil {
		return
	}
	if disk != nil && len(data) > 0 {
		verify()
	}
	if len(data) == 0 && optional {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	require(len(data) > 0, 415, "Preview unavailable for this file")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if action == "thumbnail" {
		w.Header().Set("Content-Type", "image/jpeg")
	} else {
		w.Header().Set("Content-Type", "application/json")
	}
	w.Header().Set("ETag", `"`+key+`"`)
	http.ServeContent(w, r, "", st.ModTime(), bytes.NewReader(data))
}

func (s *Server) indexedMetadata(ctx context.Context, vid, p string, st fs.FileInfo) string {
	var meta string
	scanOptional(s.db.QueryRowContext(ctx, `SELECT metadata FROM file_index
		WHERE vid=? AND path=? AND stamp=? AND suspect=0`, vid, p, stamp(st)), &meta)
	return meta
}

func (s *Server) hasCover(ctx context.Context, v volume, p string, f *os.File, st fs.FileInfo, key string) bool {
	data := s.media.cached(key)
	if data == nil {
		data = s.mediaInfo(ctx, v, p, f, st)
	}
	var meta mediaMetadata
	return json.Unmarshal(data, &meta) == nil && meta.Cover != nil && *meta.Cover
}

func (s *Server) mediaInfo(ctx context.Context, v volume, p string, f *os.File, st fs.FileInfo) []byte {
	meta := s.indexedMetadata(ctx, v.ID, p, st)
	kind := mediaType(p)
	var result object
	if meta != "" {
		check(json.Unmarshal([]byte(meta), &result))
	}
	// Older indexed audio predates cover detection and may report a picture as video.
	if meta == "" || kind == "audio" && result["cover"] == nil {
		meta, _ = s.indexMedia(ctx, f, p)
		result = nil
		check(json.Unmarshal([]byte(meta), &result))
	}
	if kind == "audio" || kind == "video" {
		result["transcode"] = s.media.conversion
		_, wav := waveHeader(f)
		result["waveform"] = s.media.ffmpeg != "" || wav
	}
	return checked(json.Marshal(result))
}
