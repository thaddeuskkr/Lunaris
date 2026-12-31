package server

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

func TestHistoryJobs(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 14}, 200)
	check(os.Mkdir(f.file("Folder"), 0700))
	check(os.WriteFile(f.file("Folder/notes"), []byte("original"), 0600))
	check(os.WriteFile(f.file("keep"), []byte("retained"), 0600))
	for _, p := range []string{"Folder/notes", "Folder", "keep"} {
		f.call("POST", "files", f.op("delete", p), 200)
	}
	var review historyTargets
	check(json.Unmarshal(f.call("POST", "history/selection", historySelection{Volume: f.vid, All: true, Q: "fold", Kind: "trash"}, 200).Body.Bytes(), &review))
	if len(review.Restore) != 2 || len(review.Purge) != 2 || len(review.Sample) != 2 {
		t.Fatal(review)
	}
	sel := historySelection{Volume: f.vid, Op: "purge", All: true}
	f.call("POST", "history/jobs", sel, 400)
	sel.All = false
	sel.IDs = []string{review.Purge[0], review.Purge[0]}
	f.call("POST", "history/jobs", sel, 400)
	sel.Op = "restore"
	sel.IDs = []string{review.Restore[1], review.Restore[0]}
	var restore string
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		restore = f.post("history/jobs", sel)
		f.taskState(restore, "running")
		purge := f.post("history/jobs", historySelection{Volume: f.vid, Op: "purge", IDs: review.Purge})
		f.taskState(purge, "queued")
		f.call("POST", "jobs/"+purge, object{"action": "cancel"}, 200)
		f.call("POST", "jobs/"+restore, object{"action": "cancel"}, 200)
	}()
	f.taskState(restore, "cancelled")
	f.call("POST", "jobs/"+restore, object{"action": "retry"}, 200)
	f.taskState(restore, "done")
	if b, e := os.ReadFile(f.file("Folder/notes")); e != nil || string(b) != "original" {
		t.Fatal("parent did not restore before child", e)
	}
	if f.s.exists("SELECT 1 FROM history_job_items WHERE job=?", restore) {
		t.Fatal("finished items retained")
	}

	// A failed folder must not stop later entries or be forgotten on restart.
	f.call("POST", "files", f.op("delete", "Folder"), 200)
	check(os.Mkdir(f.file("Folder"), 0700))
	id := f.post("history/jobs", historySelection{Volume: f.vid, Op: "restore", All: true})
	f.taskState(id, "failed")
	f.restart()
	remaining := "jobs/" + id + "/history"
	var issues []struct{ ID, Error string }
	check(json.Unmarshal(f.call("GET", remaining, nil, 200).Body.Bytes(), &issues))
	if len(issues) != 1 || !strings.Contains(issues[0].Error, "folder with this name") || !f.s.exists("SELECT 1 FROM background_jobs WHERE id=? AND done=1 AND total=2", id) {
		t.Fatal(issues)
	}
	check(os.Remove(f.file("Folder")))
	f.call("POST", "jobs/"+id, object{"action": "retry"}, 200)
	f.taskState(id, "done")
	if _, e := os.Stat(f.file("keep (restored 1)")); !os.IsNotExist(e) {
		t.Fatal("retry duplicated a success")
	}
	if _, e := os.Stat(f.file("Folder/notes")); e != nil {
		t.Fatal(e)
	}
}

func TestHistoryJobRevoked(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 14}, 200)
	account := object{"name": "member", "password": "a long test secret"}
	uid := f.post("admin/user", account)
	grant := func(mask int) { f.post("admin/grant", object{"id": f.vid, "principal": uid, "rights": mask}) }
	grant(All)
	member := f.call("POST", "login", account, 200).Result().Cookies()[0].Value
	f.cookie = member
	check(os.WriteFile(f.file("member-note"), []byte("saved"), 0600))
	f.call("POST", "files", f.op("delete", "member-note"), 200)
	ids := f.s.textColumn("SELECT id FROM retained")
	// Keep the job queued until a fresh server starts with different grants.
	f.s.tasks.shutdown()
	id := f.post("history/jobs", historySelection{Volume: f.vid, Op: "purge", IDs: ids})
	f.taskState(id, "queued")
	f.cookie = admin
	grant(List | Read)
	f.restart()
	f.taskState(id, "failed")
	if !f.s.exists("SELECT 1 FROM retained WHERE id=?", ids[0]) {
		t.Fatal("used revoked permission")
	}
	f.call("GET", "jobs/"+id+"/history", nil, 404)
	if body := f.call("GET", "jobs?admin", nil, 200).Body.String(); strings.Contains(body, ids[0]) || strings.Contains(body, "My files") {
		t.Fatal(body)
	}
	grant(List | Read | Delete)
	f.cookie = member
	f.call("POST", "jobs/"+id, object{"action": "retry"}, 200)
	f.taskState(id, "done")
	if f.s.exists("SELECT 1 FROM retained") {
		t.Fatal("failed to purge after retry")
	}
}

func TestLargeHistoryJob(t *testing.T) {
	if testing.Short() {
		t.Skip("large filesystem batch")
	}
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	const count = 1050
	uid := f.s.current(f.request("GET", "me", nil)).ID
	// Create the same independent, journalled copies as Trash without
	// running a thousand unrelated delete requests in this fixture.
	f.s.tx(func(tx *sql.Tx) {
		for i := range count {
			id := token()
			p := vault(id)
			check(os.WriteFile(f.file(p), []byte("kept"), 0600))
			st, e := os.Stat(f.file(p))
			check(e)
			run(tx, `INSERT INTO retained(id,vid,actor,path,kind,dir,size,created,expires,state,stamp,job)
VALUES(?,?,?,?,'trash',0,4,?,?,'stored',?,'')`, id, f.vid, uid, fmt.Sprintf("sample-%04d", i), now(), now()+86400, linkIdentity(st))
		}
	})
	var review historyTargets
	check(json.Unmarshal(f.call("POST", "history/selection", historySelection{Volume: f.vid, All: true}, 200).Body.Bytes(), &review))
	if len(review.Purge) != count || len(review.Sample) != 4 {
		t.Fatal("selection incomplete", len(review.Purge))
	}
	var queued struct {
		ID    string
		Total int
	}
	res := f.postWhenStorageIdle("history/jobs", object{"volume": f.vid, "op": "purge", "ids": review.Purge})
	check(json.Unmarshal(res.Body.Bytes(), &queued))
	if queued.Total != count {
		t.Fatal(res.Body)
	}
	for end := time.Now().Add(time.Minute); time.Now().Before(end); time.Sleep(25 * time.Millisecond) {
		if f.s.exists("SELECT 1 FROM background_jobs WHERE id=? AND state='done' AND done=total", queued.ID) {
			if f.s.exists("SELECT 1 FROM retained") || f.s.exists("SELECT 1 FROM history_job_items") {
				t.Fatal("unfinished history")
			}
			return
		}
		if f.s.exists("SELECT 1 FROM background_jobs WHERE id=? AND state='failed'", queued.ID) {
			break
		}
	}
	t.Fatal(f.call("GET", "jobs", nil, 200).Body)
}
