package server

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestBackgroundThumbnails(t *testing.T) {
	f := setup(t)
	const name = "uncached.JPG"
	src := image.NewGray(image.Rect(0, 0, 640, 480))
	// Leave room for slightly different entropy-coded lengths after editing.
	photo := mediaFile(f, name, append(mediaJPEG(src), make([]byte, 512)...))
	st, err := os.Stat(f.file(name))
	check(err)
	grid := thumbnailKey(f.vid, name, mediaIdentity(st), gridSide)
	icon := thumbnailKey(f.vid, name, mediaIdentity(st), iconSide)
	check(os.Symlink(name, f.file("alias.JPG")))
	check(os.WriteFile(f.file("broken.JPG"), []byte("not an image"), 0600))
	// Do not browse or request either size until the scan has warmed both.
	f.s.refreshIndex(f.vid)
	cache := f.s.media.disk
	deadline := time.Now().Add(10 * time.Second)
	for !cache.has(grid, icon) {
		if time.Now().After(deadline) {
			t.Fatal("background generation timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if f.s.media.cached(icon) != nil {
		t.Fatal("background scan displaced the live memory cache")
	}
	files, err := os.ReadDir(cache.root.Name())
	check(err)
	if len(files) != 2 {
		t.Fatalf("unexpected cache files %v", files)
	}
	for _, file := range files {
		info, err := file.Info()
		check(err)
		if info.Mode().Perm() != 0600 || info.Name() == name {
			t.Fatal("unsafe cache file", info)
		}
	}
	f.restart()
	for _, sample := range []struct {
		key, query string
		side       int
	}{{grid, "", gridSide}, {icon, "?small=1", iconSide}} {
		// A disk hit must bypass both occupied decoder slots.
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		m := &f.s.media
		m.previews <- struct{}{}
		m.previews <- struct{}{}
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, f.request("GET", photo+"/thumbnail"+sample.query, nil).WithContext(ctx))
		<-m.previews
		<-m.previews
		cancel()
		data := w.Body.Bytes()
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width != sample.side || !bytes.Equal(m.disk.read(sample.key), data) || !bytes.Equal(m.cached(sample.key), data) {
			t.Fatalf("disk hit failed after restart %d: %v %v", sample.side, err, cfg)
		}
	}
	// An in-place overwrite can preserve the length, inode and mtime.
	time.Sleep(10 * time.Millisecond)
	for i := range src.Pix {
		src.Pix[i] = 255
	}
	updated := mediaJPEG(src)
	updated = append(updated, make([]byte, int(st.Size())-len(updated))...)
	check(os.WriteFile(f.file(name), updated, 0600))
	check(os.Chtimes(f.file(name), st.ModTime(), st.ModTime()))
	f.restart()
	img, err := jpeg.Decode(f.call("GET", photo+"/thumbnail?small=1", nil, 200).Body)
	check(err)
	if r, _, _, _ := img.At(0, 0).RGBA(); r < 32768 {
		t.Fatal("stale disk thumbnail after in-place edit")
	}
	check(os.Remove(f.file(name)))
	f.call("GET", photo+"/thumbnail?small=1", nil, 404)
}

func TestThumbnailBudget(t *testing.T) {
	dir := t.TempDir()
	c, err := newThumbnailCache(dir, 8192)
	check(err)
	defer c.root.Close()
	a, b, d := digest("a"), digest("b"), digest("d")
	data := []byte("thumbnail")
	c.store(a, data, true, 0)
	c.store(b, data, true, 0)
	c.store(d, data, true, 0)
	if c.read(d) != nil || c.read(a) == nil {
		t.Fatal("scan evicted a cached item")
	}
	c.store(d, data, false, 0)
	if c.read(b) != nil || c.read(d) == nil || c.used != 8192 {
		t.Fatal("LRU did not evict the oldest thumbnail")
	}
	contents, err := c.root.ReadFile(a + ".thumb")
	check(err)
	check(c.root.WriteFile(d+".thumb", contents, 0600))
	if c.read(d) != nil {
		t.Fatal("bytes from another key were accepted")
	}
	check(c.root.WriteFile(a+".thumb", []byte("broken"), 0600))
	if c.read(a) != nil || c.used != 0 {
		t.Fatal("corrupt thumbnail was retained")
	}
	c.store(a, data, false, 0)
	c.store(b, data, false, 0)
	check(c.root.WriteFile(".pending", data, 0600))
	c.root.Close()
	smaller, err := newThumbnailCache(dir, 4096)
	check(err)
	defer smaller.root.Close()
	files, err := os.ReadDir(smaller.root.Name())
	check(err)
	if len(files) != 1 || smaller.used != 4096 {
		t.Fatal("startup did not enforce reduced budget or clean staging files")
	}
}

func TestThumbnailCacheFallback(t *testing.T) {
	f := setup(t)
	photo := mediaFile(f, "test.jpg", cameraSample(false))
	dir := filepath.Join(f.s.Config.Data, "thumbnails")
	f.s.Close()
	f.s = nil
	check(os.Remove(dir))
	other := t.TempDir()
	check(os.Symlink(other, dir))
	f.restart()
	f.call("DELETE", "admin/thumbnail-cache", nil, 503)
	if f.s.media.disk != nil {
		t.Fatal("followed thumbnail directory symlink")
	}
	f.call("GET", photo+"/thumbnail", nil, 200)
	entries, err := os.ReadDir(other)
	check(err)
	if len(entries) != 0 {
		t.Fatal("wrote through cache symlink")
	}
}

func TestThumbnailConcurrent(t *testing.T) {
	f := setup(t)
	m := &f.s.media
	key := digest("concurrent")
	var renders atomic.Int32
	data := []byte("same image")
	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			got := m.preview(t.Context(), key, m.disk, func() []byte {
				renders.Add(1)
				time.Sleep(20 * time.Millisecond)
				return data
			})
			if !bytes.Equal(got, data) {
				t.Error("missing concurrent result")
			}
		})
	}
	wg.Wait()
	if renders.Load() != 1 {
		t.Fatal("duplicate decodes", renders.Load())
	}
	release, _ := m.claim(digest("pending"))
	defer release()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if m.preview(ctx, digest("pending"), m.disk, func() []byte { panic("unexpected render") }) != nil {
		t.Fatal("cancelled waiter failed")
	}
}

func TestThumbnailSettings(t *testing.T) {
	f := setup(t)
	const cache = "admin/thumbnail-cache"
	type usage struct {
		Available   bool
		Limit, Used int64
		Entries     int
	}
	status := func(method string) (result usage) {
		t.Helper()
		check(json.Unmarshal(f.call(method, cache, nil, 200).Body.Bytes(), &result))
		return
	}
	settings := *f.s.settings.Load()
	if settings.ThumbnailCacheMB != 512 || status("GET") != (usage{true, 512 << 20, 0, 0}) {
		t.Fatal("wrong defaults")
	}
	for _, n := range []int64{-1, 1<<20 + 1} {
		settings.ThumbnailCacheMB = n
		f.call("PUT", "admin/settings", settings, 400)
	}
	disk := f.s.media.disk
	for _, k := range []string{"one", "two"} {
		disk.store(digest(k), make([]byte, 600<<10), false, 0)
	}
	before := status("GET")
	if before.Entries != 2 || before.Used != 2*thumbnailCost(600<<10+32) {
		t.Fatal(before)
	}
	settings.ThumbnailCacheMB = 1
	f.call("PUT", "admin/settings", settings, 200)
	trimmed := status("GET")
	if trimmed.Limit != 1<<20 || trimmed.Entries != 1 || trimmed.Used != before.Used/2 {
		t.Fatal(trimmed)
	}
	settings.ThumbnailCacheMB = 0
	f.call("PUT", "admin/settings", settings, 409)
	if status("GET") != trimmed {
		t.Fatal("conflict changed the active limit")
	}

	// Older clients do not have the field in their full settings snapshots.
	raw, _ := json.Marshal(f.s.settings.Load())
	var legacy object
	check(json.Unmarshal(raw, &legacy))
	delete(legacy, "ThumbnailCacheMB")
	f.call("PUT", "admin/settings", legacy, 200)
	if f.s.settings.Load().ThumbnailCacheMB != 1 {
		t.Fatal("lost cache limit on legacy save")
	}
	settings = *f.s.settings.Load()
	settings.ThumbnailCacheMB = 0
	f.call("PUT", "admin/settings", settings, 200)
	f.restart()
	disabled := status("GET")
	if disabled.Limit != 0 || disabled.Used != trimmed.Used || f.s.settings.Load().ThumbnailCacheMB != 0 {
		t.Fatal(disabled)
	}
	photo := mediaFile(f, "test.jpg", cameraSample(false))
	f.call("GET", photo+"/thumbnail?small=1", nil, 200)
	if status("GET") != disabled {
		t.Fatal("disabled cache wrote to disk")
	}
	check(os.WriteFile(filepath.Join(f.s.Config.Data, "thumbnails", "unrelated"), []byte("preserve"), 0600))
	rev := f.s.settings.Load().Revision
	if cleared := status("DELETE"); cleared.Used != 0 || cleared.Entries != 0 || f.s.settings.Load().Revision != rev {
		t.Fatal(cleared)
	}
	if _, err := os.Stat(filepath.Join(f.s.Config.Data, "thumbnails", "unrelated")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(f.file("test.jpg")); err != nil {
		t.Fatal(err)
	}

	// The existing worker must resume after starting with a zero limit.
	f.s.refreshIndex(f.vid)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='test.jpg'", f.vid)
	settings = *f.s.settings.Load()
	settings.ThumbnailCacheMB = 8
	f.call("PUT", "admin/settings", settings, 200)
	deadline := time.Now().Add(10 * time.Second)
	for status("GET").Entries != 2 {
		if time.Now().After(deadline) {
			t.Fatal("cache did not resume")
		}
		time.Sleep(25 * time.Millisecond)
	}
	f.restart()
	if got := status("GET"); got.Limit != 8<<20 || got.Used <= 0 || got.Entries != 2 {
		t.Fatal(got)
	}
	f.post("admin/user", object{"name": "reader", "password": "reader-password"})
	f.cookie = f.call("POST", "login", object{"name": "reader", "password": "reader-password"}, 200).Result().Cookies()[0].Value
	f.call("GET", cache, nil, 403)
	f.call("DELETE", cache, nil, 403)
	f.cookie = ""
	f.call("GET", cache, nil, 401)
	f.call("DELETE", cache, nil, 401)
}

func TestThumbnailClearDuringRender(t *testing.T) {
	f := setup(t)
	m := &f.s.media
	waiting, proceed, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	key := digest("old")
	go func() {
		defer close(done)
		m.preview(t.Context(), key, m.disk, func() []byte {
			close(waiting)
			<-proceed
			return []byte("late")
		})
	}()
	<-waiting
	m.preview(t.Context(), digest("metadata"), nil, func() []byte { return []byte("metadata") })
	m.preview(t.Context(), digest("cached"), m.disk, func() []byte { return []byte("stored") })
	f.call("DELETE", "admin/thumbnail-cache", nil, 200)
	close(proceed)
	<-done
	if m.cached(key) != nil || m.cached(digest("cached")) != nil || m.disk.read(key) != nil || m.disk.read(digest("cached")) != nil || m.cached(digest("metadata")) == nil {
		t.Fatal("clearing should drop cached and in-flight thumbnails only")
	}
}

func TestThumbnailJobs(t *testing.T) {
	f := setup(t)
	// Hold the startup indexer and populate the inventory directly. Its automatic
	// thumbnail pass would otherwise replace the manual job's progress between polls.
	f.s.index.mu.Lock()
	defer f.s.index.mu.Unlock()
	const api = "admin/thumbnail-cache"
	check(os.Mkdir(f.file("Event"), 0700))
	photo := mediaFile(f, "Event/raw.nef", cameraSample(true))
	f.s.indexPass(t.Context(), map[string]bool{f.vid: true})
	f.call("POST", api, object{"volume": f.vid, "path": "../Event"}, 400)
	f.call("DELETE", api, nil, 200)
	f.call("POST", api, object{"volume": f.vid, "path": "Event"}, 200)
	var state struct {
		Job                   thumbnailProgress
		Hits, Misses, Entries int
	}
	poll := func() { check(json.Unmarshal(f.call("GET", api, nil, 200).Body.Bytes(), &state)) }
	for deadline := time.Now().Add(8 * time.Second); ; time.Sleep(30 * time.Millisecond) {
		poll()
		if state.Entries == 2 && state.Job.Manual && state.Job.Checked == 1 && state.Job.State == "done" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal(state)
		}
	}
	f.call("GET", photo+"/thumbnail", nil, 200)
	f.call("GET", photo+"/thumbnail", nil, 200)
	poll()
	if state.Hits != 2 || state.Misses != 0 || state.Job.Total != 1 || state.Job.Failed != 0 {
		t.Fatal(state)
	}
	f.call("POST", api, object{"stop": true}, 200)
}
