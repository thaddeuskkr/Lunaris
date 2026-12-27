package server

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestRawPreviewSettings(t *testing.T) {
	t.Setenv("LUNARIS_MEDIA_TOOLS", "")
	f := setup(t)
	const endpoint = "admin/settings"
	current := func() Settings {
		var view struct{ Settings Settings }
		check(json.Unmarshal(f.call("GET", endpoint, nil, 200).Body.Bytes(), &view))
		return view.Settings
	}
	baseline := RawPreviewSettings{128, 30, 1}
	cfg := current()
	if cfg.RAWPreviews != baseline || strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "RAWPreviews") {
		t.Fatal("unexpected defaults or public exposure")
	}
	for _, bad := range []RawPreviewSettings{{0, 30, 1}, {257, 30, 1}, {128, 0, 1}, {128, 601, 1}, {128, 30, 0}, {128, 30, 9}} {
		cfg.RAWPreviews = bad
		f.call("PUT", endpoint, cfg, 400)
	}
	if current().RAWPreviews != baseline {
		t.Fatal("invalid write changed settings")
	}
	cfg.RAWPreviews = RawPreviewSettings{1, 60, 2}
	f.call("PUT", endpoint, cfg, 200)
	f.call("PUT", endpoint, cfg, 409)
	photo := mediaFile(f, "sensor.dng", sensorDNG(960, 640, 6))
	f.call("GET", photo+"/thumbnail?large=1", nil, 415)
	// Embedded previews continue to work even above the sensor input limit.
	embedded := mediaFile(f, "embedded.nef", append(cameraSample(true), make([]byte, 2<<20)...))
	f.call("GET", embedded+"/thumbnail?large=1", nil, 200)
	f.s.refreshIndex(f.vid)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE path='sensor.dng'")
	cfg = current()
	cfg.RAWPreviews = RawPreviewSettings{192, 90, 3}
	f.call("PUT", endpoint, cfg, 200)
	// Increasing a limit reschedules previously skipped files without browsing.
	st, err := os.Stat(f.file("sensor.dng"))
	check(err)
	key := thumbnailKey(f.vid, "sensor.dng", mediaIdentity(st), viewerSide)
	for deadline := time.Now().Add(15 * time.Second); !f.s.media.disk.has(key); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("no render after increasing input limit")
		}
	}
	f.call("GET", photo+"/thumbnail?large=1", nil, 200)
	// Old full-snapshot clients omit the group. Their saves must retain it.
	snapshot, _ := json.Marshal(current())
	var old object
	check(json.Unmarshal(snapshot, &old))
	delete(old, "RAWPreviews")
	f.call("PUT", endpoint, old, 200)
	f.restart()
	if current().RAWPreviews != cfg.RAWPreviews {
		t.Fatal("limits lost after upgrade or restart")
	}
	limits, free := f.s.media.raw.acquire(t.Context(), "check", false)
	free()
	if limits != cfg.RAWPreviews {
		t.Fatal("saved limits not applied after restart", limits)
	}
	// Existing installations without the group start with the previous behaviour.
	_, err = f.s.db.Exec("UPDATE settings SET value=json_remove(value,'$.RAWPreviews') WHERE key='runtime'")
	check(err)
	f.restart()
	if current().RAWPreviews != baseline {
		t.Fatal("legacy defaults")
	}
}

func TestRawPoolResize(t *testing.T) {
	var pool rawPool
	initial := defaults().RAWPreviews
	pool.configure(initial)
	held, first := pool.acquire(t.Context(), "first", true)
	type grant struct {
		limits RawPreviewSettings
		free   func()
	}
	pending := make(chan grant, 1)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	go func() {
		limits, free := pool.acquire(ctx, "second", false)
		pending <- grant{limits, free}
	}()
	for {
		pool.mu.Lock()
		waiting := pool.interactive
		pool.mu.Unlock()
		if waiting > 0 {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("did not queue while full")
		}
		time.Sleep(time.Millisecond)
	}
	raised := RawPreviewSettings{256, 600, 2}
	pool.configure(raised)
	second := <-pending
	if second.free == nil || second.limits != raised || held != initial {
		t.Fatal("wrong admission settings")
	}
	pool.configure(initial)
	first()
	blocked, stop := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer stop()
	if _, free := pool.acquire(blocked, "third", true); free != nil {
		t.Fatal("lowered limit ignored")
	}
	pool.configure(raised)
	duplicate, finish := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer finish()
	if _, free := pool.acquire(duplicate, "second", true); free != nil {
		t.Fatal("same RAW admitted twice")
	}
	_, third := pool.acquire(ctx, "third", true)
	if third == nil {
		t.Fatal("unrelated render blocked")
	}
	second.free()
	third()
	if len(pool.active) != 0 || pool.interactive != 0 {
		t.Fatal("leaked capacity")
	}
}
