package server

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"
)

func (f *fixture) taskState(id, state string) {
	f.Helper()
	for end := time.Now().Add(8 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		rows := f.s.rows("SELECT state,error FROM background_jobs WHERE id=?", id)
		if len(rows) > 0 && rows[0]["state"] == state {
			return
		}
		if len(rows) > 0 && rows[0]["state"] == "failed" {
			f.Fatal(rows)
		}
	}
	f.Fatal("task timeout", f.s.rows("SELECT state,error FROM background_jobs WHERE id=?", id))
}
func (f *fixture) reviewed(op operation) operation {
	var plan mutationPlan
	check(json.Unmarshal(f.call("POST", "files/plan", op, 200).Body.Bytes(), &plan))
	op.Proof = plan.Proof
	return op
}
func TestFileJobs(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("dest"), 0700))
	for _, name := range []string{"a", "b", "c"} {
		check(os.WriteFile(f.file(name), []byte(name), 0600))
	}
	group := f.op("move", "a", "b")
	group.To = "Folder"
	group.NewFolder = true
	f.call("POST", "files", f.reviewed(group), 200)
	data, e := os.ReadFile(f.file("Folder/a"))
	check(e)
	if string(data) != "a" {
		t.Fatal("group missing")
	}
	copy := f.op("copy", "Folder", "c")
	copy.To = "dest"
	copy = f.reviewed(copy)
	// Pause item execution to exercise both queued and active cancellation.
	var id string
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		id = f.post("jobs", taskRequest{Operation: copy})
		f.taskState(id, "running")
		other := f.post("jobs", taskRequest{Operation: copy})
		f.call("POST", "jobs/"+other, object{"action": "cancel"}, 200)
		f.taskState(other, "cancelled")
		f.call("POST", "jobs/"+id, object{"action": "cancel"}, 200)
	}()
	f.taskState(id, "cancelled")
	f.call("POST", "jobs/"+id, object{"action": "retry"}, 200)
	f.taskState(id, "done")
	check(os.WriteFile(f.file("dest/c"), []byte("changed"), 0600))
	for _, op := range []operation{f.op("move", "dest/Folder/a"), f.op("delete", "dest/c")} {
		if op.Op == "move" {
			op.To = "dest"
		}
		id = f.post("jobs", taskRequest{Operation: f.reviewed(op)})
		f.taskState(id, "done")
	}
	if _, e := os.Stat(f.file("dest/c")); !os.IsNotExist(e) {
		t.Fatal("delete failed")
	}
	if _, e := os.Stat(f.file("dest/a")); e != nil {
		t.Fatal("move failed")
	}
	del := f.reviewed(f.op("delete", "c"))
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		id = f.post("jobs", taskRequest{Operation: del})
		check(os.WriteFile(f.file("c"), []byte("replacement"), 0600))
	}()
	f.taskState(id, "failed")
	if b, e := os.ReadFile(f.file("c")); e != nil || string(b) != "replacement" {
		t.Fatal("deleted changed file")
	}
}
func TestJobFailureDetails(t *testing.T) {
	f := setup(t)
	for _, name := range []string{"first.txt", "private-name.txt"} {
		check(os.WriteFile(f.file(name), []byte(name), 0600))
	}
	del := f.reviewed(f.op("delete", "first.txt", "private-name.txt"))
	var id string
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		id = f.post("jobs", taskRequest{Operation: del})
		check(os.WriteFile(f.file("private-name.txt"), []byte("replacement"), 0600))
	}()
	f.taskState(id, "failed")
	f.restart()
	var jobs []struct {
		Done                    int
		Label, StoppedAt, Error string
	}
	check(json.Unmarshal(f.call("GET", "jobs", nil, 200).Body.Bytes(), &jobs))
	if len(jobs) != 1 || jobs[0].Done != 1 || jobs[0].Label != "first.txt" || jobs[0].StoppedAt != "private-name.txt" || !strings.Contains(jobs[0].Error, "Source changed") {
		t.Fatal(jobs)
	}
	for _, want := range []string{"The source changed", "Check the server logs"} {
		body := f.call("GET", "jobs?admin=1", nil, 200).Body.String()
		if !strings.Contains(body, want) || strings.Contains(body, ".txt") || strings.Contains(body, `"error"`) || strings.Contains(body, `"label"`) || strings.Contains(body, "stoppedAt") {
			t.Fatal(body)
		}
		run(f.s.db, "UPDATE background_jobs SET error=? WHERE id=?", "Permission denied: /private-name.txt", id)
	}
}

func TestStorageFaults(t *testing.T) {
	for err, want := range map[error]int{syscall.EDQUOT: 507, syscall.ENOSPC: 507, syscall.EROFS: 403} {
		f := asFault(&os.PathError{Op: "write", Path: "private-name.txt", Err: err})
		if f.Code != want || strings.Contains(f.Message, ".txt") || strings.Contains(adminJobFailure(f.Message), "Check the server logs") {
			t.Fatal(f)
		}
	}
}

func TestPreparedArchive(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("folder"), 0700))
	check(os.WriteFile(f.file("folder/sample.txt"), []byte("contents"), 0600))
	id := f.post("jobs", taskRequest{Operation: f.op("archive", "folder")})
	f.taskState(id, "done")
	route := "jobs/" + id + "/archive"
	first := f.call("GET", route, nil, 200)
	tag := first.Header().Get("ETag")
	if tag == "" {
		t.Fatal("missing etag")
	}
	f.restart()
	w := httptest.NewRecorder()
	r := f.request("GET", route, nil)
	r.Header.Set("If-Range", tag)
	r.Header.Set("Range", "bytes=10-")
	f.s.ServeHTTP(w, r)
	if w.Code != 206 || !bytes.Equal(w.Body.Bytes(), first.Body.Bytes()[10:]) {
		t.Fatal(w.Code)
	}
	check(os.WriteFile(f.file("download.zip"), first.Body.Bytes(), 0600))
	run(f.s.db, "INSERT INTO files VALUES(?,?,?)", "sample", f.vid, "download.zip")
	var info struct {
		Version string
		Entries []member
	}
	check(json.Unmarshal(f.call("GET", "files/sample/entries", nil, 200).Body.Bytes(), &info))
	in := extraction{Version: info.Version, Name: "unpacked", Entries: []int{0, 1}}
	extract := f.post("jobs", taskRequest{File: "sample", Extract: &in})
	f.taskState(extract, "done")
	data, e := os.ReadFile(f.file("unpacked/folder/sample.txt"))
	check(e)
	if string(data) != "contents" {
		t.Fatal("bad archive contents")
	}
	admin := f.cookie
	f.post("admin/user", object{"name": "outsider", "password": "a long test secret"})
	f.cookie = f.call("POST", "login", object{"name": "outsider", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	f.call("GET", route, nil, 404)
	f.call("GET", "jobs?admin", nil, 403)
	f.call("POST", "jobs/"+id, object{"action": "dismiss"}, 404)
	f.cookie = admin
	check(os.WriteFile(f.file("folder/sample.txt"), []byte("changed"), 0600))
	f.call("GET", route, nil, 409)
	f.call("POST", "jobs/"+id, object{"action": "dismiss"}, 200)
	if _, e := os.Stat(f.s.bundlePath(id)); !os.IsNotExist(e) {
		t.Fatal("bundle left on disk")
	}
}

func TestTaskRevocation(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	uid := f.post("admin/user", object{"name": "analyst", "password": "a long test secret"})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": All}, 200)
	check(os.WriteFile(f.file("resume.txt"), []byte("content"), 0600))
	f.cookie = f.call("POST", "login", object{"name": "analyst", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	owner := f.cookie
	id := f.post("jobs", taskRequest{Operation: f.op("archive", "resume.txt")})
	f.taskState(id, "done")
	route := "jobs/" + id + "/archive"
	f.call("GET", route, nil, 200)
	f.cookie = admin
	f.call("GET", route, nil, 404)
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List}, 200)
	f.cookie = owner
	f.call("GET", route, nil, 403)
	f.call("POST", "jobs", taskRequest{Operation: f.op("archive", "resume.txt")}, 403)
	run(f.s.db, "UPDATE background_jobs SET updated=? WHERE id=?", now()-86401, id)
	f.s.expireTasks()
	if _, e := os.Stat(f.s.bundlePath(id)); !os.IsNotExist(e) {
		t.Fatal("expired archive not removed")
	}
}
