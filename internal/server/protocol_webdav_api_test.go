package server

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestWebDAVAPI(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	pass := f.mountPassword(false).Password
	check(os.Mkdir(f.file("work"), 0700))
	endpoint := textFile(f, "work/file.txt", "original")
	rev := textRead(f, endpoint)["revision"]
	file := "/" + f.vid + "/work/file.txt"
	token := f.dav(pass, "LOCK", file, davExclusive, 200).Header().Get("Lock-Token")
	if w := textSave(f, endpoint, rev, "browser"); w.Code != 423 {
		t.Fatalf("web text save while locked: %d %s", w.Code, w.Body)
	}
	if doc := textRead(f, endpoint); doc["editable"] != false || doc["webdavLocked"] != true || doc["text"] != "original" {
		t.Fatal(doc)
	}
	var list struct {
		Items    []item
		Revision string
	}
	page := f.call("GET", "files?volume="+f.vid+"&path=work&watch=1&versions=1", nil, 200)
	check(json.Unmarshal(page.Body.Bytes(), &list))
	it := list.Items[0]
	if !it.WebDAVLocked || it.WebDAVLockExpires <= now()*1000 || strings.Contains(page.Body.String(), "opaquelocktoken") {
		t.Fatal(page.Body)
	}
	lockStatus := func(want int64) {
		t.Helper()
		status := textRead(f, "files/"+it.ID+"/lock")
		doc := textRead(f, endpoint)
		if len(status) != 1 || status["expires"] != float64(want) || doc["webdavLockExpires"] != status["expires"] {
			t.Fatal(status, doc)
		}
	}
	lockStatus(it.WebDAVLockExpires)
	probe := func(locked, changed bool) {
		t.Helper()
		visible := object{"path": it.Path, "size": it.Size, "modified": it.Modified, "webdavLocked": locked}
		res := f.call("POST", "files/changes", object{"volume": f.vid, "path": "work", "revision": list.Revision, "visible": []object{visible}}, 200)
		var out struct{ Changed bool }
		check(json.Unmarshal(res.Body.Bytes(), &out))
		if out.Changed != changed {
			t.Fatal(res.Body)
		}
	}
	probe(false, true)
	probe(true, false)
	// Neither a session nor an API bearer credential can submit DAV tokens.
	req := f.request("POST", "files", f.op("delete", it.Path))
	req.Header.Del("Cookie")
	req.Header.Set("Authorization", "Bearer "+pass)
	req.Header.Set("If", "("+token+")")
	res := httptest.NewRecorder()
	f.s.ServeHTTP(res, req)
	if res.Code != 423 {
		t.Fatal(res.Code, res.Body)
	}
	f.call("POST", "prune", object{"volume": f.vid, "id": it.ID, "path": it.Path, "version": it.Version}, 423)
	for _, p := range []string{it.Path, "work"} {
		rename := f.op("rename", p)
		rename.Name = "renamed"
		f.call("POST", "files", rename, 423)
		del := f.op("delete", p)
		f.call("POST", "files", del, 423)
		f.call("POST", "jobs", taskRequest{Operation: f.reviewed(del)}, 423)
	}
	f.call("POST", "files", f.op("copy", it.Path), 200)
	if got := string(checked(os.ReadFile(f.file("file.txt")))); got != "original" {
		t.Fatal(got)
	}
	f.dav(pass, "UNLOCK", file, "", 204, "Lock-Token", token)
	lockStatus(0)
	probe(true, true)
	if w := textSave(f, endpoint, rev, "browser"); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
}

func TestWebDAVAPIUploads(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	pass := f.mountPassword(false).Password
	textFile(f, "a.txt", "before")
	body := []byte("after")
	m := f.upload("a.txt", body)
	m.Policy = "replace"
	id := f.post("uploads", m)
	f.call("PUT", "uploads/"+id+"/0", body, 200)
	file := "/" + f.vid + "/a.txt"
	lock := f.dav(pass, "LOCK", file, davExclusive, 200).Header().Get("Lock-Token")
	f.call("POST", "uploads/"+id+"/finish", nil, 423)
	f.call("POST", "uploads?resume="+id, m, 423)
	var plan struct{ Conflicts []fileConflict }
	check(json.Unmarshal(f.call("POST", "uploads/plan", object{"volume": f.vid, "policy": "ask", "files": []object{{"path": "a.txt", "size": 5}}}, 200).Body.Bytes(), &plan))
	if len(plan.Conflicts) != 1 || plan.Conflicts[0].Replace || !plan.Conflicts[0].WebDAVLocked {
		t.Fatal(plan)
	}
	for _, policy := range []string{"replace", "newer", "different"} {
		m := f.upload("a.txt", []byte("competing"))
		m.Policy = policy
		m.Mtime = 2200000000000
		f.call("POST", "uploads", m, 423)
	}
	if got := string(checked(os.ReadFile(f.file("a.txt")))); got != "before" || f.s.load(id).State != "active" {
		t.Fatal(got)
	}
	f.dav(pass, "UNLOCK", file, "", 204, "Lock-Token", lock)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	if got := string(checked(os.ReadFile(f.file("a.txt")))); got != "after" {
		t.Fatal(got)
	}
	lock = f.dav(pass, "LOCK", file, davExclusive, 200).Header().Get("Lock-Token")
	f.call("DELETE", "uploads/"+id, nil, 423)
	run(f.s.db, "UPDATE uploads SET ttl=1,finished=? WHERE id=?", now()-5, id)
	f.s.sweep()
	if f.s.load(id).State != "done" || string(checked(os.ReadFile(f.file("a.txt")))) != "after" {
		t.Fatal("expired locked upload removed")
	}
	f.dav(pass, "UNLOCK", file, "", 204, "Lock-Token", lock)
	f.s.sweep()
	if _, err := os.Stat(f.file("a.txt")); !os.IsNotExist(err) {
		t.Fatal("expiry not retried", err)
	}
}

func TestWebDAVAPIConflicts(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	pass := f.mountPassword(false).Password
	check(os.Mkdir(f.file("work"), 0700))
	textFile(f, "work/file.txt", "original")
	textFile(f, "file.txt", "incoming")
	batch := renameRequest{Volume: f.vid, Paths: []string{"file.txt", "work/file.txt"}, Template: "renamed{ext}"}
	var preview struct{ Proof string }
	check(json.Unmarshal(f.call("POST", "rename", batch, 200).Body.Bytes(), &preview))
	batch.Apply = preview.Proof
	op := f.op("move", "file.txt")
	op.To = "work"
	op = f.reviewed(op)
	op.Decisions = []string{"replace"}
	file := "/" + f.vid + "/work/file.txt"
	f.dav(pass, "LOCK", file, davExclusive, 200)
	f.call("POST", "rename", batch, 423)
	f.call("POST", "files", op, 423)
	f.call("POST", "jobs", taskRequest{Operation: op}, 423)
	var plan mutationPlan
	check(json.Unmarshal(f.call("POST", "files/plan", op, 200).Body.Bytes(), &plan))
	if len(plan.Conflicts) != 1 || !plan.Conflicts[0].WebDAVLocked || plan.Conflicts[0].Replace {
		t.Fatal(plan)
	}
	op.Decisions = []string{"keep"}
	f.call("POST", "files", op, 200)
	other := t.TempDir()
	cross := f.op("move", "work")
	res := f.postWhenStorageIdle("admin/volume", object{"name": "Other", "root": other})
	var added struct{ ID string }
	check(json.Unmarshal(res.Body.Bytes(), &added))
	cross.ToVolume = added.ID
	f.call("POST", "files", cross, 423)
	if _, err := os.Stat(other + "/work"); !os.IsNotExist(err) {
		t.Fatal("cross-drive copy started", err)
	}
	if string(checked(os.ReadFile(f.file("work/file.txt")))) != "original" || string(checked(os.ReadFile(f.file("work/file (1).txt")))) != "incoming" {
		t.Fatal("unexpected replacement")
	}
}

func TestWebDAVAPIShared(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	pass := f.mountPassword(false).Password
	reader, cookie := f.testReader("reader")
	check(os.Mkdir(f.file("work"), 0700))
	textFile(f, "work/file.txt", "original")
	route := "direct-shares/" + f.shareItem(f.vid, reader, directAll)
	folder := textRead(f, "files?volume="+f.vid+"&path=work")["folderID"].(string)
	id, link := f.shareLink(folder, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestRead}, 200)
	f.call("GET", link+"/lock?path=file.txt", nil, 403)
	f.call("PUT", "shares/"+id, object{"permissions": guestRead | guestDelete}, 200)
	file := "/" + f.vid + "/work/file.txt"
	f.dav(pass, "LOCK", file, davExclusive, 200)
	checkListing := func(base string) {
		t.Helper()
		var list struct{ Items []item }
		check(json.Unmarshal(f.call("GET", base+"/browser/list", nil, 200).Body.Bytes(), &list))
		if len(list.Items) != 1 || !list.Items[0].WebDAVLocked {
			t.Fatal(list.Items)
		}
		status := textRead(f, base+"/browser/lock?path=file.txt")
		if len(status) != 1 || status["expires"] != float64(list.Items[0].WebDAVLockExpires) {
			t.Fatal(status)
		}
	}
	f.cookie = cookie
	checkListing(route)
	doc := textRead(f, route+"/browser/text?path=file.txt")
	if doc["editable"] != false || doc["webdavLocked"] != true {
		t.Fatal(doc)
	}
	if w := textSave(f, route+"/content?path=file.txt", doc["revision"], "shared"); w.Code != 423 {
		t.Fatal(w.Code, w.Body)
	}
	f.call("POST", route+"/action", object{"op": "delete", "path": "file.txt"}, 423)
	checkListing(link)
	f.cookie = ""
	if status := textRead(f, link+"/lock?path=file.txt"); len(status) != 1 || status["expires"] != doc["webdavLockExpires"] {
		t.Fatal(status, doc)
	}
	if body := f.call("GET", link+"/files", nil, 200).Body.String(); !strings.Contains(body, `"WebDAVLocked":true`) {
		t.Fatal(body)
	}
	f.call("DELETE", link+"/file?path=file.txt", nil, 423)
	if got := string(checked(os.ReadFile(f.file("work/file.txt")))); got != "original" {
		t.Fatal(got)
	}
}

func TestWebDAVAPIJobs(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	device := f.mountPassword(false)
	textFile(f, "original.txt", "original")
	rename := f.op("rename", "original.txt")
	rename.Name = "work.txt"
	undo := f.call("POST", "files", rename, 200).Header().Get("X-Lunaris-Undo")

	// Pause dispatch so Finder can lock the file after a job is admitted.
	f.s.tasks.shutdown()
	id := f.post("jobs", taskRequest{Operation: f.reviewed(f.op("delete", "work.txt"))})
	f.taskState(id, "queued")
	f.dav(device.Password, "LOCK", "/"+f.vid+"/work.txt", davExclusive, 200)
	f.call("POST", "undo/"+undo, nil, 423)
	f.s.dispatchTasks(t.Context())
	f.taskState(id, "failed")
	if !f.s.exists("SELECT 1 FROM background_jobs WHERE id=? AND error=?", id, davLockedMessage) {
		t.Fatal("missing lock error on delayed job")
	}
	if got := string(checked(os.ReadFile(f.file("work.txt")))); got != "original" {
		t.Fatal(got)
	}
	// Revoking the locking credential releases the file for browser actions.
	f.call("DELETE", "devices/"+device.ID, nil, 200)
	f.call("POST", "undo/"+undo, nil, 200)
	if got := string(checked(os.ReadFile(f.file("original.txt")))); got != "original" {
		t.Fatal(got)
	}
}
