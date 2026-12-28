package server

import (
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func TestUploadInactivityPolicy(t *testing.T) {
	f := setup(t)
	c := *f.s.settings.Load()
	if c.UploadInactivityDays != 7 {
		t.Fatal("unexpected default", c.UploadInactivityDays)
	}
	for _, days := range []int{-1, 3651} {
		c.UploadInactivityDays = days
		f.call("PUT", "admin/settings", c, 400)
	}
	id := f.post("uploads", f.upload("keep.txt", []byte("keep")))
	f.call("PUT", "uploads/"+id+"/0", []byte("keep"), 200)
	j := f.s.load(id)
	old := now() - 40*86400
	run(f.s.db, "UPDATE uploads SET created=? WHERE id=?", old, id)
	// Simulate upgrading a database without activity or the new setting.
	run(f.s.db, "DROP TABLE upload_activity")
	run(f.s.db, "UPDATE settings SET value=json_remove(value,'$.UploadInactivityDays') WHERE key='runtime'")
	f.restart()
	c = *f.s.settings.Load()
	if c.UploadInactivityDays != 7 || !f.s.exists("SELECT 1 FROM upload_activity WHERE id=? AND touched>?", id, now()-60) {
		t.Fatal("missing upgrade grace period")
	}
	c.UploadInactivityDays = 0
	f.call("PUT", "admin/settings", c, 200)
	run(f.s.db, "UPDATE upload_activity SET touched=? WHERE id=?", old, id)
	f.restart()
	f.s.sweep()
	if f.s.load(id).State != "active" || !f.s.exists("SELECT 1 FROM upload_activity WHERE id=? AND touched=?", id, old) {
		t.Fatal("disabled cleanup removed a job or restart reset its age")
	}
	var view struct{ Settings object }
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &view))
	delete(view.Settings, "UploadInactivityDays")
	f.call("PUT", "admin/settings", view.Settings, 200)
	c = *f.s.settings.Load()
	if c.UploadInactivityDays != 0 {
		t.Fatal("old client changed policy")
	}
	c.UploadInactivityDays = 30
	f.call("PUT", "admin/settings", c, 200)
	f.s.expireIdleUpload(id)
	if f.s.accountReservations(j.UID, "") != 0 {
		t.Fatal("expired job kept its reservation")
	}
	f.s.sweep()
	if f.s.exists("SELECT 1 FROM uploads WHERE id=?", id) {
		t.Fatal("cleanup did not remove the expired job")
	}
	if _, err := os.Stat(f.file(j.part())); !os.IsNotExist(err) {
		t.Fatal("expired part retained", err)
	}
}

func TestUploadActivity(t *testing.T) {
	f := setup(t)
	m := f.upload("parts", []byte("keep"))
	id := f.post("uploads", m)
	stale := func() { run(f.s.db, "UPDATE upload_activity SET touched=? WHERE id=?", now()-8*86400, id) }
	checkFresh := func() {
		t.Helper()
		// Force the recheck even though a previous candidate scan is stale.
		f.s.expireIdleUpload(id)
		if f.s.load(id).State != "active" {
			t.Fatal("recent activity expired")
		}
	}
	run(f.s.db, "UPDATE uploads SET created=? WHERE id=?", now()-90*86400, id)
	checkFresh()
	stale()
	f.call("POST", "uploads/"+id+"/touch", nil, 200)
	checkFresh()
	stale()
	f.call("POST", "uploads?resume="+id, m, 200)
	checkFresh()
	stale()
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	checkFresh()
	stale()
	// The exclusive verification lock blocks a stale candidate as well.
	lock := f.s.lockFor(id)
	lock.Lock()
	f.s.expireIdleUpload(id)
	lock.Unlock()
	if f.s.load(id).State != "active" {
		t.Fatal("expired during verification")
	}
	r := f.request("PUT", "uploads/"+id+"/0", nil)
	rd, wr := io.Pipe()
	defer wr.Close()
	r.Body, r.ContentLength = rd, 4
	w := httptest.NewRecorder()
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		defer rd.Close()
		f.s.ServeHTTP(w, r)
	}()
	_, err := wr.Write([]byte("ke"))
	check(err)
	f.s.sweep()
	if f.s.load(id).State != "active" {
		t.Fatal("expired during PUT")
	}
	_, err = wr.Write([]byte("ep"))
	check(err)
	check(wr.Close())
	<-finished
	if w.Code != 200 || w.Header().Get("X-Lunaris-Upload-Version") == "" {
		t.Fatal("chunk failed", w.Code, w.Body)
	}
	checkFresh()
	stale()
	f.call("PUT", "uploads/"+id+"/0", []byte("keep"), 200)
	checkFresh()
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	if f.s.exists("SELECT 1 FROM upload_activity WHERE id=?", id) {
		t.Fatal("completed job still tracked")
	}

	// Reading history, status or browsing files does not renew a stalled job.
	id = f.post("uploads", f.upload("inactive", []byte("x")))
	stale()
	f.call("GET", "uploads", nil, 200)
	f.call("GET", "uploads/"+id, nil, 200)
	f.restart()
	deadline := time.Now().Add(5 * time.Second)
	for f.s.exists("SELECT 1 FROM uploads WHERE id=?", id) {
		if time.Now().After(deadline) {
			t.Fatal("startup did not expire inactive job")
		}
		time.Sleep(10 * time.Millisecond)
	}
	data, err := os.ReadFile(f.file("parts"))
	if err != nil || string(data) != "keep" {
		t.Fatal("lost published file", err)
	}
}

func TestDelayedCancellation(t *testing.T) {
	f := setup(t)
	m := f.upload("other tab", []byte("work"))
	id := f.post("uploads", m)
	stale := object{"ids": []string{id}, "versions": object{id: 1}}
	assertKept := func() {
		t.Helper()
		var result struct{ Failed map[string]string }
		check(json.Unmarshal(f.call("POST", "uploads/cancel", stale, 200).Body.Bytes(), &result))
		if result.Failed[id] == "" || f.s.load(id).State != "active" {
			t.Fatal("stale cancellation discarded newer work")
		}
	}
	l := f.s.lockFor(id)
	l.RLock()
	func() { defer l.RUnlock(); assertKept() }()
	f.call("POST", "uploads?resume="+id, m, 200)
	assertKept()
	f.call("PUT", "uploads/"+id+"/0", []byte("work"), 200)
	stale["versions"] = object{id: 2}
	assertKept()
	f.call("POST", "uploads/cancel", object{"ids": []string{id}, "versions": object{id: 3}}, 200)
	if f.s.exists("SELECT 1 FROM uploads WHERE id=?", id) {
		t.Fatal("unchanged job was not cancelled")
	}

	// A lost start response can still be resolved beyond the normal receipt lifetime.
	start := token()
	r := f.request("POST", "uploads", m)
	r.Header.Set("X-Lunaris-Start", start)
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	run(f.s.db, "UPDATE upload_starts SET expires=? WHERE request=?", now()-86400, start)
	f.s.sweep()
	f.call("POST", "uploads/cancel", object{"starts": []string{start}, "versions": object{}}, 200)
	if f.s.exists("SELECT 1 FROM uploads WHERE state='active'") {
		t.Fatal("forgot a pending registration")
	}
}
