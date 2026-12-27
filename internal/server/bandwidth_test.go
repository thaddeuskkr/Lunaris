package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestBandwidth(t *testing.T) {
	f := setup(t)
	pref := transferPreferences{Parallel: 2, Chunks: 3, Policy: "skip", UploadLimit: 5}
	f.call("PUT", "preferences/transfers", pref, 400)
	pref.UploadLimit = 128
	pref.DownloadLimit = 128
	f.call("PUT", "preferences/transfers", pref, 200)
	content := bytes.Repeat([]byte{9}, 32<<10)
	job := f.post("uploads", f.upload("picture.png", content))
	start := time.Now()
	f.call("PUT", "uploads/"+job+"/0", content, 200)
	if time.Since(start) < 225*time.Millisecond {
		t.Error("unpaced upload")
	}
	f.call("POST", "uploads/"+job+"/finish", nil, 200)
	job = f.post("uploads", f.upload("copy.png", content))
	f.call("POST", "uploads/"+job+"/finish", nil, 200)
	var id string
	check(f.s.db.QueryRow("SELECT id FROM files WHERE path='picture.png'").Scan(&id))
	f.call("GET", "files/"+id+"?preview", nil, 200)
	start = time.Now()
	var group sync.WaitGroup
	for range 2 {
		group.Go(func() {
			w := httptest.NewRecorder()
			r := f.request("GET", "files/"+id, nil)
			r.Header.Set("Range", "bytes=16384-")
			f.s.ServeHTTP(w, r)
			if w.Code != 206 || w.Body.Len() != 16384 || w.Header().Get("ETag") == "" {
				t.Error("range response changed")
			}
		})
	}
	group.Wait()
	if time.Since(start) < 225*time.Millisecond {
		t.Error("did not share cap across downloads")
	}
	f.restart()
	var stats struct{ Sent, Received, Reused, Verified int }
	check(json.Unmarshal(f.call("GET", "transfers/stats", nil, 200).Body.Bytes(), &stats))
	if stats.Sent != len(content) || stats.Received != len(content) || stats.Verified != 2*len(content) || stats.Reused != len(content) {
		t.Fatalf("unexpected totals %+v", stats)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	limiter := f.s.limits(f.s.current(f.request("GET", "me", nil)).ID)
	if limiter.up.wait(ctx, 600) != context.Canceled {
		t.Error("cancel ignored")
	}
	pref.UploadLimit = 0
	f.call("PUT", "preferences/transfers", pref, 200)
	if limiter.up.rate.Load() != 0 {
		t.Error("stale limit")
	}
}

func TestAdminBandwidth(t *testing.T) {
	f := setup(t)
	id := f.s.current(f.request("GET", "me", nil)).ID
	edit := object{"id": id, "name": "admin", "admin": true, "uploadLimit": 31, "downloadLimit": 128}
	b := f.s.limits(id)
	f.call("POST", "admin/user", edit, 400)
	edit["uploadLimit"] = 64
	f.call("POST", "admin/user", edit, 200)
	f.call("PUT", "preferences/transfers", transferPreferences{Parallel: 2, Chunks: 3, Policy: "skip", UploadLimit: 1024}, 200)
	if b.up.rate.Load() != 64<<10 || b.down.admin.rate.Load() != 128<<10 {
		t.Fatal("incorrect ceilings")
	}
	content := bytes.Repeat([]byte{7}, 16<<10)
	job := f.post("uploads", f.upload("limited.png", content))
	start := time.Now()
	f.call("PUT", "uploads/"+job+"/0", content, 200)
	if time.Since(start) < 225*time.Millisecond || b.up.bytes.Load() != int64(len(content)) {
		t.Fatal("cap or accounting failed")
	}
	f.restart()
	delete(edit, "uploadLimit")
	edit["downloadLimit"] = 0
	f.call("POST", "admin/user", edit, 200)
	if c := f.s.bandwidthCap(id); c.Download != 0 || c.Upload != 64 {
		t.Fatal(c)
	}
}

func TestMeteredGuest(t *testing.T) {
	f := setup(t)
	id := f.s.current(f.request("GET", "me", nil)).ID
	f.call("POST", "admin/user", object{"id": id, "name": "admin", "admin": true, "downloadLimit": 128}, 200)
	content := bytes.Repeat([]byte{5}, 64<<10)
	job := f.post("uploads", f.upload("test.bin", content))
	f.call("PUT", "uploads/"+job+"/0", content, 200)
	f.call("POST", "uploads/"+job+"/finish", nil, 200)
	var file string
	check(f.s.db.QueryRow("SELECT id FROM files WHERE path='test.bin'").Scan(&file))
	_, guest := f.shareLink(file, "")
	r := f.request("GET", guest+"/download", nil)
	r.Header.Del("Cookie")
	start := time.Now()
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { defer close(done); f.s.ServeHTTP(w, r) }()
	b := f.s.limits(id)
	for b.down.streams.Load() == 0 && time.Since(start) < 250*time.Millisecond {
		time.Sleep(5 * time.Millisecond)
	}
	var report struct {
		Streams []struct {
			ID        string
			Downloads int
		}
	}
	check(json.Unmarshal(f.call("GET", "admin/overview", nil, 200).Body.Bytes(), &report))
	<-done
	if len(report.Streams) != 1 || report.Streams[0].ID != id || report.Streams[0].Downloads != 1 || w.Code != 200 || time.Since(start) < 465*time.Millisecond || !bytes.Equal(w.Body.Bytes(), content) || b.down.streams.Load() != 0 {
		t.Fatal(report, w.Code, time.Since(start))
	}
}
