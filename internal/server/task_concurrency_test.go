package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

type taskStatus struct {
	ID, State, Waiting, Undo, Target, Phase        string
	Size, Work, Processed, Verified, Bytes, Reused int64
	Skipped                                        int
}

func (f *fixture) taskInfo(id string) taskStatus {
	f.Helper()
	var jobs []taskStatus
	check(json.Unmarshal(f.call("GET", "jobs", nil, 200).Body.Bytes(), &jobs))
	for _, j := range jobs {
		if j.ID == id {
			return j
		}
	}
	f.Fatal("job not found")
	return taskStatus{}
}

func TestTaskScheduling(t *testing.T) {
	f := setup(t)
	for _, p := range []string{"A", "B", "C", "small"} {
		check(os.WriteFile(f.file(p), []byte("data"), 0600))
	}
	check(os.Mkdir(f.file("empty"), 0700))
	check(os.Mkdir(f.file("dest"), 0700))
	// Pause both archive writers without relying on machine or disk speed.
	for range cap(f.s.compressors) {
		f.s.compressors <- struct{}{}
	}
	defer func() {
		for range cap(f.s.compressors) {
			<-f.s.compressors
		}
	}()
	archive := func(name string) string { return f.post("jobs", taskRequest{Operation: f.op("archive", name)}) }
	first, second := archive("A"), archive("B")
	f.taskState(first, "running")
	f.taskState(second, "running")
	third := archive("C")
	conflict := f.post("jobs", taskRequest{Operation: f.reviewed(f.op("delete", "A"))})
	copy := f.op("copy", "small")
	copy.To = "dest"
	small := f.post("jobs", taskRequest{Operation: f.reviewed(copy)})
	f.taskState(small, "done")
	other := f.post("jobs", taskRequest{Operation: f.reviewed(f.op("delete", "empty"))})
	f.taskState(other, "done")
	for id, want := range map[string]string{third: "capacity", conflict: "path"} {
		j := f.taskInfo(id)
		if j.State != "queued" || j.Waiting != want {
			t.Fatalf("%+v", j)
		}
	}
	// A blocked path must not use the reserved slot. Retrying must obey
	// the same per-owner admission limit as an initial submission.
	var extra []string
	for range 12 {
		extra = append(extra, archive("A"))
	}
	f.call("POST", "jobs", taskRequest{Operation: f.op("archive", "A")}, 429)
	f.call("POST", "jobs/"+extra[0], object{"action": "cancel"}, 200)
	extra = append(extra, archive("B"))
	f.call("POST", "jobs/"+extra[0], object{"action": "retry"}, 429)
	for _, id := range extra[1:] {
		f.call("POST", "jobs/"+id, object{"action": "cancel"}, 200)
	}
	rename := f.op("rename", "A")
	rename.Name = "renamed"
	f.call("POST", "files", rename, 409)
	for _, id := range []string{third, conflict, first, second} {
		f.call("POST", "jobs/"+id, object{"action": "cancel"}, 200)
		f.taskState(id, "cancelled")
	}
	f.call("POST", "files", rename, 200)
	var a, b taskPaths
	a.add("drive", "FoLder/é/Item")
	b.add("drive", "folder/e\u0301")
	if !a.overlaps(b) || !b.overlaps(a) {
		t.Fatal("case or normalization bypassed path claim")
	}
}

func TestTaskMoveAndUndo(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 30}, 200)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	check(os.Mkdir(f.file("Source"), 0700))
	check(os.WriteFile(f.file("Source/item"), []byte("new"), 0600))
	check(home.Root.WriteFile("item", []byte("old"), 0600))
	op := f.op("move", "Source/item")
	op.ToVolume = home.ID
	op = f.reviewed(op)
	op.Decisions = []string{"keep"}
	id := f.post("jobs", taskRequest{Operation: op})
	f.taskState(id, "done")
	result := f.taskInfo(id)
	if result.Undo == "" || result.Target != "item (1)" || result.Bytes != 3 {
		t.Fatalf("%+v", result)
	}
	if strings.Contains(f.call("GET", "jobs?admin=1", nil, 200).Body.String(), result.Undo) {
		t.Fatal("undo leaked")
	}
	var reverse struct{ Job string }
	route := "undo/" + result.Undo + "?background=1"
	check(json.Unmarshal(f.call("POST", route, nil, 200).Body.Bytes(), &reverse))
	f.taskState(reverse.Job, "done")
	f.call("POST", route, nil, 404)
	if b, e := os.ReadFile(f.file("Source/item")); e != nil || string(b) != "new" {
		t.Fatal("undo failed", e)
	}
	if b, e := home.Root.ReadFile("item"); e != nil || string(b) != "old" {
		t.Fatal("original changed", e)
	}
	if f.s.exists("SELECT 1 FROM tree_reservations") {
		t.Fatal("reservation leak")
	}
}

func TestTaskRetryUndo(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("dest"), 0700))
	for _, p := range []string{"one", "two"} {
		check(os.WriteFile(f.file(p), []byte(p), 0600))
	}
	op := f.op("move", "one", "two")
	op.To = "dest"
	op = f.reviewed(op)
	var id string
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		id = f.post("jobs", taskRequest{Operation: op})
		check(os.WriteFile(f.file("dest/two"), []byte("new arrival"), 0600))
	}()
	f.taskState(id, "failed")
	if b, err := os.ReadFile(f.file("dest/one")); err != nil || string(b) != "one" {
		t.Fatal("first item did not finish", err)
	}
	f.restart()
	check(os.Remove(f.file("dest/two")))
	f.call("POST", "jobs/"+id, object{"action": "retry"}, 200)
	f.taskState(id, "done")
	f.call("POST", "undo/"+f.taskInfo(id).Undo, nil, 200)
	for _, p := range op.Paths {
		if b, err := os.ReadFile(f.file(p)); err != nil || string(b) != p {
			t.Fatal("undo lost an item across retry", p, err)
		}
	}
}

func TestTaskTreeReservation(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{MaxFiles: 3}, 200)
	u := f.s.current(f.request("GET", "me", nil))
	v := f.s.access(u, f.vid, Write)
	reservation := f.s.reserveTree(token(), u, v, "dest", 100, 3)
	f.call("POST", "uploads", f.upload("other", []byte("one")), 413)
	f.s.cleanupTransient(v.Root, reservation, false)
	f.post("uploads", f.upload("other", []byte("one")))
}

func TestTaskConflictDecisions(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	check(os.Mkdir(f.file("dest"), 0700))
	op := f.op("copy", "A", "B", "C")
	op.To = "dest"
	for _, p := range op.Paths {
		check(os.WriteFile(f.file(p), []byte("incoming"), 0600))
		check(os.WriteFile(f.file("dest/"+p), []byte("existing"), 0600))
	}
	op = f.reviewed(op)
	op.Decisions = []string{"keep", "skip", "replace"}
	id := f.post("jobs", taskRequest{Operation: op})
	f.taskState(id, "done")
	result := f.taskInfo(id)
	if result.Undo != "" || result.Skipped != 1 {
		t.Fatalf("%+v", result)
	}
	for name, want := range map[string]string{"A": "existing", "A (1)": "incoming", "B": "existing", "C": "incoming"} {
		if b, e := os.ReadFile(f.file("dest/" + name)); e != nil || string(b) != want {
			t.Fatal(name, e)
		}
	}
	if !f.s.exists("SELECT 1 FROM retained WHERE kind='version' AND state='stored'") {
		t.Fatal("version lost")
	}
	op = f.reviewed(op)
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		id = f.post("jobs", taskRequest{Operation: op})
		check(os.WriteFile(f.file("dest/C"), []byte("changed"), 0600))
	}()
	f.taskState(id, "failed")
	if b, e := os.ReadFile(f.file("dest/C")); e != nil || string(b) != "changed" {
		t.Fatal("stale replacement", e)
	}
}

func TestTaskStageRevalidation(t *testing.T) {
	f := setup(t)
	check(os.WriteFile(f.file("source"), []byte("file"), 0600))
	check(os.Mkdir(f.file("dest"), 0700))
	op := f.op("copy", "source")
	op.To = "dest"
	op = f.reviewed(op)
	// Hold the mutation lock until the worker starts and cancel before it
	// can publish. A retry must still enforce the new destination rules.
	var id string
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		id = f.post("jobs", taskRequest{Operation: op})
		f.taskState(id, "running")
		f.call("POST", "jobs/"+id, object{"action": "cancel"}, 200)
	}()
	f.taskState(id, "cancelled")
	f.call("PUT", "rules?volume="+f.vid, driveRules{MaxSize: 1}, 200)
	f.call("POST", "jobs/"+id, object{"action": "retry"}, 200)
	f.taskState(id, "failed")
	if _, err := os.Stat(f.file("dest/source")); !os.IsNotExist(err) {
		t.Fatal("unauthorized publication")
	}
}

func TestTaskLargeMove(t *testing.T) {
	if testing.Short() {
		t.Skip("stages a large file")
	}
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 30}, 200)
	home := f.s.openHome(f.s.current(f.request("GET", "me", nil)).ID)
	defer home.Root.Close()
	check(os.Mkdir(f.file("empty"), 0700))
	check(os.WriteFile(f.file("large"), nil, 0600))
	check(os.Truncate(f.file("large"), 256*mib))
	move := f.op("move", "large")
	move.ToVolume = home.ID
	move = f.reviewed(move)
	started := time.Now()
	id := f.post("jobs", taskRequest{Operation: move})
	for !f.s.exists("SELECT 1 FROM tree_reservations") {
		if time.Since(started) > 8*time.Second {
			t.Fatal("no active reservation", f.taskInfo(id))
		}
		time.Sleep(time.Millisecond)
	}
	start := time.Now()
	del := f.reviewed(f.op("delete", "empty"))
	elapsed := time.Since(start)
	other := f.post("jobs", taskRequest{Operation: del})
	f.taskState(other, "done")
	j := f.taskInfo(id)
	t.Logf("delete review %s, delete complete %s, large move %s (%s)", elapsed, time.Since(start), j.State, j.Phase)
	if j.State != "running" || j.Work != 3*256*mib {
		t.Fatalf("%+v", j)
	}
	f.taskState(id, "done")
	t.Log("move duration", time.Since(started))
	if _, e := os.Stat(f.file("large")); !os.IsNotExist(e) {
		t.Fatal(e)
	}
	if st, e := home.Root.Stat("large"); e != nil || st.Size() != 256*mib {
		t.Fatal(e)
	}
	// Move it back, first with a cancellation during verification and
	// then with a destination rule change while staging is unlocked.
	// Keep both directions on the verified path even on a single filesystem.
	f.call("PUT", "rules?volume="+home.ID, driveRules{Retention: 30}, 200)
	move.Volume, move.ToVolume = home.ID, f.vid
	move = f.reviewed(move)
	waitForPhase := func(id, phase string) {
		t.Helper()
		for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
			if job := f.taskInfo(id); job.Phase == phase {
				return
			} else if job.State != "queued" && job.State != "running" {
				t.Fatalf("missed %s: %+v", phase, job)
			}
		}
		t.Fatal("timed out waiting for", phase)
	}
	id = f.post("jobs", taskRequest{Operation: move})
	waitForPhase(id, "verifying")
	f.call("POST", "jobs/"+id, object{"action": "cancel"}, 200)
	f.taskState(id, "cancelled")
	f.call("POST", "jobs/"+id, object{"action": "retry"}, 200)
	waitForPhase(id, "copying")
	var rules driveRules
	route := "rules?volume=" + f.vid
	check(json.Unmarshal(f.call("GET", route, nil, 200).Body.Bytes(), &rules))
	rules.MaxSize = 1024
	f.call("PUT", route, rules, 200)
	f.taskState(id, "failed")
	if _, e := os.Stat(f.file("large")); !os.IsNotExist(e) {
		t.Fatal("published after cancellation or rule change", e)
	}
	if st, e := home.Root.Stat("large"); e != nil || st.Size() != 256*mib {
		t.Fatal("lost original", e)
	}
	if f.s.exists("SELECT 1 FROM tree_reservations") {
		t.Fatal("cancelled or failed job leaked its reservation")
	}
}
