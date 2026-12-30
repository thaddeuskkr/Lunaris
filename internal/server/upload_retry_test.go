package server

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

// The finish response can disappear after publication. A retry must resolve
// the exact original job even if the same manifest has since been queued again.
func TestPublishedUploadRetry(t *testing.T) {
	f := setup(t)
	data := []byte("expected")
	m := f.upload("paper.txt", data)
	check(os.WriteFile(f.file(m.Path), []byte("keep"), 0600))
	start := token()
	send := func(in manifest, query, request string, want int) (response struct{ ID, State, Target string }) {
		t.Helper()
		r := f.request("POST", "uploads"+query, in)
		r.Header.Set("X-Lunaris-Start", request)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("start returned %d instead of %d: %s", w.Code, want, w.Body)
		}
		check(json.Unmarshal(w.Body.Bytes(), &response))
		return
	}
	id := send(m, "", start, 200).ID
	f.call("PUT", "uploads/"+id+"/0", data, 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	f.call("DELETE", "uploads/"+id+"?cancel", nil, 409)
	f.restart()
	got := send(m, "", start, 200)
	if got.State != "done" || got.ID != id || got.Target != "paper (1).txt" {
		t.Fatal("lost publication receipt", got)
	}
	newID := send(m, "", token(), 200).ID
	if newID == id || send(m, "?resume="+id, "", 200) != got || send(m, "", start, 200) != got {
		t.Fatal("old attempt was confused with a new one")
	}
	wrong := f.upload(m.Path, []byte("different"))
	send(wrong, "?resume="+id, "", 409)
	send(wrong, "", start, 409)
	send(m, "?resume="+newID, start, 409)
	check(os.WriteFile(f.file(got.Target), []byte("external edit"), 0600))
	send(m, "", start, 409)
	if f.s.load(newID).State != "active" || f.s.accountReservations(f.s.load(id).UID, "") != m.Size {
		t.Fatal("replay disturbed another reservation")
	}
}

func TestGuestCancellationRetry(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("inbox"), 0700))
	var folder struct{ FolderID string }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=inbox", nil, 200).Body.Bytes(), &folder))
	share, link := f.shareLink(folder.FolderID, "")
	f.call("PUT", "shares/"+share, object{"permissions": guestWrite}, 200)
	secret := token()
	call := func(method, endpoint string, data any, want int) (response struct{ ID, State string }) {
		t.Helper()
		r := f.request(method, link+"/uploads"+endpoint+"?name=example.txt", data)
		r.Header.Del("Cookie")
		r.Header.Set("X-Lunaris-Resume", secret)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("guest %s %s: %d %s", method, endpoint, w.Code, w.Body)
		}
		if want == 200 && (endpoint == "" || method == "POST") {
			check(json.Unmarshal(w.Body.Bytes(), &response))
		}
		return
	}
	m := object{"size": 2, "chunk": 2 * mib, "hashes": []string{digest("ok")}}
	late := secret
	call("DELETE", "", nil, 200)
	secret = token()
	id := call("POST", "", m, 200).ID
	call("PUT", "/"+id+"/0", []byte("ok"), 200)
	key := secret
	secret = token()
	call("DELETE", "/"+id, nil, 404)
	secret = key
	if call("DELETE", "", nil, 200).State != "cancelled" {
		t.Fatal("unconfirmed cancellation")
	}
	f.restart()
	for _, secret = range []string{late, key} {
		call("POST", "", m, 409)
		call("DELETE", "", nil, 200)
	}
	if f.s.exists("SELECT 1 FROM uploads WHERE policy='guest'") {
		t.Fatal("cancelled guest reservation came back")
	}

	// A running chunk must not keep quota or acknowledge bytes after
	// cancellation. Stage cleanup waits until the writer releases its lock.
	secret = token()
	id = call("POST", "", m, 200).ID
	j := f.s.load(id)
	r := f.request("PUT", link+"/uploads/"+id+"/0?name=example.txt", nil)
	r.Header.Del("Cookie")
	r.Header.Set("X-Lunaris-Resume", secret)
	rd, wr := io.Pipe()
	defer wr.Close()
	r.Body, r.ContentLength = rd, 2
	w := httptest.NewRecorder()
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		defer rd.Close()
		f.s.ServeHTTP(w, r)
	}()
	_, err := wr.Write([]byte("o"))
	check(err)
	call("DELETE", "", nil, 200)
	if f.s.accountReservations(j.UID, "") != 0 || f.s.load(id).State != "abandoned" {
		t.Fatal("busy guest cancellation did not commit")
	}
	_, err = wr.Write([]byte("k"))
	check(err)
	check(wr.Close())
	<-finished
	if w.Code != 409 || f.s.exists("SELECT 1 FROM parts WHERE id=?", id) {
		t.Fatal("cancelled chunk acknowledged", w.Code)
	}
	f.s.sweep()
	if _, err := os.Stat(f.file(j.part())); !os.IsNotExist(err) {
		t.Fatal("busy part still present", err)
	}

	secret = token()
	id = call("POST", "", m, 200).ID
	call("PUT", "/"+id+"/0", []byte("ok"), 200)
	call("POST", "/"+id+"/finish", nil, 200)
	if call("DELETE", "", nil, 200).State != "done" || call("POST", "", m, 200).State != "done" {
		t.Fatal("cancellation hid completed upload")
	}
	call("DELETE", "/"+id, nil, 409)
	data, err := os.ReadFile(f.file("inbox/example.txt"))
	if err != nil || string(data) != "ok" {
		t.Fatal("guest publication lost", err)
	}

	// Simulate interruption after the link succeeds but before SQLite
	// records publication. Both finish and cancel must reconcile it once.
	for _, action := range []string{"finish", "cancel"} {
		secret = token()
		id = call("POST", "", m, 200).ID
		call("PUT", "/"+id+"/0", []byte("ok"), 200)
		part := f.file(f.s.load(id).part())
		info, err := os.Stat(part)
		check(err)
		target := "inbox/" + action + ".txt"
		check(os.Link(part, f.file(target)))
		run(f.s.db, "UPDATE uploads SET state='publishing',stamp=?,target=? WHERE id=?", stamp(info), target, id)
		if action == "finish" && call("POST", "/"+id+"/finish", nil, 200).State != "done" {
			t.Fatal("guest finish did not recover")
		}
		if call("DELETE", "", nil, 200).State != "done" || call("POST", "", m, 200).State != "done" {
			t.Fatal("guest receipt did not survive recovery")
		}
		if _, err := os.Stat(part); !os.IsNotExist(err) {
			t.Fatal("part survived publication", err)
		}
	}
	if !f.s.exists("SELECT 1 FROM share_activity WHERE share=? AND uploads=3", share) {
		t.Fatal("incorrect guest publication count")
	}
}

// A one-shot write cannot safely be retried without its original preconditions.
// Simulate a crash before the journal, before rename and just after rename.
func TestInterruptedTransientWrites(t *testing.T) {
	f := setup(t)
	var uid string
	check(f.s.db.QueryRow("SELECT id FROM users WHERE name='admin'").Scan(&uid))
	for _, name := range []string{"staged", "pending", "published"} {
		j := job{ID: name, UID: uid, Volume: f.vid, Path: name, Size: 3, Chunk: 2 * mib, Policy: "replace", State: "guest"}
		check(os.WriteFile(f.file(j.Path), []byte("original"), 0600))
		check(os.WriteFile(f.file(j.part()), []byte("new"), 0600))
		st, err := os.Stat(f.file(j.part()))
		check(err)
		f.s.tx(func(tx *sql.Tx) {
			insertTransient(tx, j, digest("new"))
			if name != "staged" {
				run(tx, "UPDATE uploads SET state='publishing',stamp=?,target=path WHERE id=?", stamp(st), j.ID)
			}
		})
		if name == "published" {
			check(os.Rename(f.file(j.part()), f.file(j.Path)))
		}
		f.call("GET", "uploads/"+j.ID, nil, 404)
		f.call("POST", "uploads/cancel", object{"ids": []string{j.ID}}, 200)
		if !f.s.exists("SELECT 1 FROM transient_uploads WHERE id=?", j.ID) {
			t.Fatal("browser took ownership of a transient write")
		}
	}
	if f.call("GET", "uploads", nil, 200).Body.String() != "[]\n" {
		t.Fatal("transient writes in upload history")
	}
	f.restart()
	deadline := time.Now().Add(5 * time.Second)
	for f.s.exists("SELECT 1 FROM transient_uploads") {
		if time.Now().After(deadline) {
			t.Fatal("interrupted writes were not recovered")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if f.s.exists("SELECT 1 FROM uploads WHERE state!='done'") || f.s.load("published").State != "done" || f.s.accountReservations(uid, "") != 0 {
		t.Fatal("incorrect recovery or stranded reservation")
	}
	for name, want := range map[string]string{"staged": "original", "pending": "original", "published": "new"} {
		data, err := os.ReadFile(f.file(name))
		if err != nil || string(data) != want {
			t.Fatal("unexpected contents", name, err)
		}
		if _, err := os.Stat(f.file(job{ID: name}.part())); !os.IsNotExist(err) {
			t.Fatal("leaked part", name, err)
		}
	}
}

func TestFailedStagingCleanup(t *testing.T) {
	f := setup(t)
	root, err := os.OpenRoot(f.dir)
	check(err)
	defer root.Close()
	var uid string
	check(f.s.db.QueryRow("SELECT id FROM users WHERE name='admin'").Scan(&uid))
	j := job{ID: token(), Path: "test", UID: uid, Volume: f.vid, Size: 4, Chunk: 2 * mib, Policy: "replace"}
	f.s.tx(func(tx *sql.Tx) { insertTransient(tx, j, digest("test")) })
	// A nonempty directory reliably fails unlink, even when testing as root.
	check(root.Mkdir(j.part(), 0700))
	check(os.WriteFile(f.file(j.part()+"/obstruction"), []byte("keep"), 0600))
	f.s.cleanupTransient(root, j, true)
	if f.s.load(j.ID).State != "abandoned" || f.s.accountReservations(uid, "") != 0 {
		t.Fatal("lost cleanup record or held reservation")
	}
	f.s.sweep()
	if !f.s.exists("SELECT 1 FROM uploads WHERE id=?", j.ID) {
		t.Fatal("unresolved part lost its record")
	}
	check(root.Remove(j.part() + "/obstruction"))
	f.s.sweep()
	if _, err := root.Stat(j.part()); !os.IsNotExist(err) || f.s.exists("SELECT 1 FROM uploads WHERE id=?", j.ID) {
		t.Fatal("did not retry failed cleanup", err)
	}
}

func TestUploadRetryPolicy(t *testing.T) {
	f := setup(t)
	publicLimit := func() int {
		t.Helper()
		cookie := f.cookie
		f.cookie = ""
		defer func() { f.cookie = cookie }()
		var profile struct{ UploadRetries *int }
		check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &profile))
		if profile.UploadRetries == nil {
			t.Fatal("missing public retry setting")
		}
		return *profile.UploadRetries
	}
	if publicLimit() != 6 {
		t.Fatal("unexpected default")
	}
	c := *f.s.settings.Load()
	for _, invalid := range []int{-1, 11} {
		c.UploadRetries = invalid
		f.call("PUT", "admin/settings", c, 400)
	}
	for _, limit := range []int{10, 0} {
		c = *f.s.settings.Load()
		c.UploadRetries = limit
		f.call("PUT", "admin/settings", c, 200)
		f.restart()
		var view struct{ Settings object }
		check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &view))
		delete(view.Settings, "UploadRetries")
		f.call("PUT", "admin/settings", view.Settings, 200)
		if publicLimit() != limit {
			t.Fatal("lost saved retry count", limit)
		}
	}
	run(f.s.db, "UPDATE settings SET value=json_remove(value,'$.UploadRetries') WHERE key='runtime'")
	f.restart()
	if publicLimit() != 6 {
		t.Fatal("missing default on upgrade")
	}
}
