package server

import (
	"context"
	"encoding/json"
	"os"
	"testing"
)

// Freeze the dispatcher and leave the precise durable state a crash at
// each filesystem/SQLite boundary would leave. No timing hooks in production.
func TestRestartHistoryBoundaries(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	f.s.tasks.shutdown()
	v := f.s.volumes(user{Admin: true})[0]
	keep := func(p string) string {
		check(os.WriteFile(f.file(p), []byte(p), 0600))
		f.call("POST", "files", f.op("delete", p), 200)
		var id string
		check(f.s.db.QueryRow("SELECT id FROM retained WHERE path=? ORDER BY rowid DESC LIMIT 1", p).Scan(&id))
		return id
	}
	start := func(op string, ids ...string) string {
		id := f.post("history/jobs", historySelection{Volume: f.vid, Op: op, IDs: ids})
		run(f.s.db, "UPDATE background_jobs SET state='running' WHERE id=?", id)
		return id
	}
	intent := func(job, id, state, dest string) {
		run(f.s.db, "UPDATE retained SET job=?,state=?,dest=? WHERE id=?", job, state, dest, id)
	}
	completed, pre, post, todo := keep("completed"), keep("before"), keep("after"), keep("pending")
	restore := start("restore", completed, pre, post, todo)
	u := f.s.current(f.request("GET", "me", nil))
	ctx := context.WithValue(t.Context(), progressKey{}, &work{id: restore, s: f.s})
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		f.s.applyHistory(ctx, u, completed, "restore", f.vid)
	}()
	// A previously completed file is allowed to have changed since then.
	check(os.WriteFile(f.file("completed"), []byte("edited"), 0600))
	intent(restore, pre, "restoring", "before")
	intent(restore, post, "restoring", "after (restored 1)")
	check(os.WriteFile(f.file("after"), []byte("live"), 0600))
	renameNew(v, vault(post), "after (restored 1)")
	prior, absent, waiting := keep("prior"), keep("absent"), keep("waiting")
	purge := start("purge", prior, absent, waiting)
	intent(purge, prior, "purging", "")
	intent(purge, absent, "purging", "")
	check(v.Root.Remove(vault(absent)))
	check(os.WriteFile(f.file("absent"), []byte("new live file"), 0600))
	// A new deletion with the same visible path is a different retained ID.
	later := keep("waiting")
	f.restart()
	for _, id := range []string{restore, purge} {
		f.taskState(id, "done")
		if !f.s.exists("SELECT 1 FROM background_jobs WHERE id=? AND done=total", id) || f.s.exists("SELECT 1 FROM history_job_items WHERE job=?", id) {
			t.Fatal("incorrect checkpoint", id)
		}
	}
	f.restart()
	for p, want := range map[string]string{"completed": "edited", "before": "before", "after": "live", "after (restored 1)": "after", "pending": "pending", "absent": "new live file"} {
		if b, e := os.ReadFile(f.file(p)); e != nil || string(b) != want {
			t.Fatal(p, e, string(b))
		}
	}
	for _, p := range []string{"after (restored 2)", "completed (restored 1)", vault(prior), vault(waiting)} {
		if _, e := os.Stat(f.file(p)); !os.IsNotExist(e) {
			t.Fatal("unexpected replay", p, e)
		}
	}
	if left := f.s.textColumn("SELECT id FROM retained"); len(left) != 1 || left[0] != later {
		t.Fatal(left)
	}
}

func TestRestartHistoryAmbiguous(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	f.s.tasks.shutdown()
	for _, p := range []string{"changed", "changed-vault", "untouched", "missing", "good", "cancelled", "expired"} {
		check(os.WriteFile(f.file(p), []byte(p), 0600))
		f.call("POST", "files", f.op("delete", p), 200)
	}
	lookup := func(path string) string { return f.s.textColumn("SELECT id FROM retained WHERE path=?", path)[0] }
	restore := f.post("history/jobs", historySelection{Volume: f.vid, Op: "restore", IDs: []string{lookup("changed"), lookup("untouched"), lookup("good"), lookup("expired")}})
	purge := f.post("history/jobs", historySelection{Volume: f.vid, Op: "purge", IDs: []string{lookup("changed-vault"), lookup("missing")}})
	cancelled := f.post("history/jobs", historySelection{Volume: f.vid, Op: "purge", IDs: []string{lookup("cancelled")}})
	run(f.s.db, "UPDATE background_jobs SET state='running'")
	run(f.s.db, "UPDATE job_recovery SET cancelled=1 WHERE job=?", cancelled)
	run(f.s.db, "UPDATE retained SET job=?,state='restoring',dest=path WHERE path='changed'", restore)
	run(f.s.db, "UPDATE retained SET job=?,state='restoring',dest=path,expires=1 WHERE path='expired'", restore)
	run(f.s.db, "UPDATE retained SET job=?,state='purging' WHERE path='changed-vault'", purge)
	run(f.s.db, "UPDATE history_job_items SET error='Earlier conflict' WHERE job=? AND id=?", restore, lookup("untouched"))
	check(os.Remove(f.file(vault(lookup("changed")))))
	check(os.WriteFile(f.file("changed"), []byte("replacement"), 0600))
	replaced := vault(lookup("changed-vault"))
	check(os.WriteFile(f.file(replaced), []byte("replacement"), 0600))
	// A missing copy without this job's recorded intent is not proof of success.
	check(os.Remove(f.file(vault(lookup("missing")))))
	f.restart()
	f.taskState(restore, "failed")
	f.taskState(purge, "failed")
	f.taskState(cancelled, "cancelled")
	f.s.sweepHistory()
	for _, name := range []string{"changed", replaced} {
		b, e := os.ReadFile(f.file(name))
		if e != nil || string(b) != "replacement" {
			t.Fatal("replacement modified", name, e)
		}
	}
	if !f.s.exists("SELECT 1 FROM background_jobs WHERE id=? AND done=1", restore) ||
		!f.s.exists("SELECT 1 FROM background_jobs WHERE id=? AND done=0", purge) ||
		!f.s.exists("SELECT 1 FROM retained WHERE path='cancelled'") ||
		!f.s.exists("SELECT 1 FROM retained WHERE path='untouched'") {
		t.Fatal("incorrect recovery")
	}
	if b, e := os.ReadFile(f.file("good")); e != nil || string(b) != "good" {
		t.Fatal("unrelated item failed", e)
	}
	if _, e := os.Stat(f.file("expired")); !os.IsNotExist(e) {
		t.Fatal("expired copy restored", e)
	}
}

func TestRestartTaskCheckpoint(t *testing.T) {
	f := setup(t)
	f.s.tasks.shutdown()
	check(os.Mkdir(f.file("dest"), 0700))
	for _, name := range []string{"first", "next", "ambiguous", "cancel", "protected", "modified"} {
		check(os.WriteFile(f.file(name), []byte(name), 0600))
	}
	start := func(op operation) string {
		id := f.post("jobs", taskRequest{Operation: f.reviewed(op)})
		run(f.s.db, "UPDATE background_jobs SET state='running' WHERE id=?", id)
		return id
	}
	op := f.op("move", "first", "next")
	op.To = "dest"
	id := start(op)
	var j work
	j.id, j.s, j.uid = id, f.s, f.s.current(f.request("GET", "me", nil)).ID
	check(json.Unmarshal([]byte(f.s.textColumn("SELECT spec FROM background_jobs WHERE id=?", id)[0]), &j.plan))
	ctx := context.WithValue(t.Context(), progressKey{}, &j)
	step := j.mutatePath(ctx, j.owner(), Write|Move, false, 0)
	j.checkpoint(step, true)
	// This running copy claimed the path before the overlapping deletion
	// queued. A restart must not move it behind that deletion.
	check(os.WriteFile(f.file("ordered"), []byte("original"), 0600))
	ordered := f.op("copy", "ordered")
	ordered.To = "dest"
	earlier := start(ordered)
	later := f.post("jobs", taskRequest{Operation: f.reviewed(f.op("delete", "ordered"))})
	run(f.s.db, "UPDATE background_jobs SET updated=updated-1 WHERE id=?", later)
	other := start(f.op("delete", "ambiguous"))
	run(f.s.db, "UPDATE job_recovery SET publishing=1 WHERE job=?", other)
	cancelled := start(f.op("delete", "cancel"))
	run(f.s.db, "UPDATE job_recovery SET cancelled=1 WHERE job=?", cancelled)
	changed := start(f.op("delete", "modified"))
	check(os.WriteFile(f.file("modified"), []byte("different"), 0600))
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	protected := start(f.op("delete", "protected"))
	f.call("PUT", "rules?volume="+f.vid, driveRules{Revision: 1}, 200)
	f.restart()
	f.taskState(id, "done")
	f.taskState(earlier, "done")
	f.taskState(later, "done")
	if b, e := os.ReadFile(f.file("dest/ordered")); e != nil || string(b) != "original" {
		t.Fatal("queued deletion overtook interrupted copy", e)
	}
	f.taskState(other, "failed")
	f.taskState(cancelled, "cancelled")
	f.taskState(changed, "failed")
	f.taskState(protected, "failed")
	f.call("POST", "undo/"+f.taskInfo(id).Undo, nil, 200)
	for _, name := range []string{"first", "next", "ambiguous", "cancel", "protected", "modified"} {
		if _, e := os.Stat(f.file(name)); e != nil {
			t.Fatal(e)
		}
	}
}

func TestRestartGraceful(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	for _, p := range []string{"resume", "cancel"} {
		check(os.WriteFile(f.file(p), []byte("hello"), 0600))
		f.call("POST", "files", f.op("delete", p), 200)
	}
	var resume, cancel string
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		start := func(p string) string {
			id := f.post("history/jobs", historySelection{Volume: f.vid, Op: "restore", All: true, Path: p})
			f.taskState(id, "running")
			return id
		}
		resume, cancel = start("resume"), start("cancel")
		f.call("POST", "jobs/"+cancel, object{"action": "cancel"}, 200)
		f.s.tasks.shutdown()
	}()
	f.restart()
	f.taskState(resume, "done")
	f.taskState(cancel, "cancelled")
	if _, e := os.Stat(f.file("cancel")); !os.IsNotExist(e) {
		t.Fatal(e)
	}
	if _, e := os.Stat(f.file("resume")); e != nil {
		t.Fatal(e)
	}
}
