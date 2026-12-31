package server

import (
	"database/sql"
	"encoding/json"
	"os"
	"testing"
)

func TestDriveMoveAtQuota(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	check(home.Root.Mkdir("folder", 0700))
	check(home.Root.Mkdir("folder/empty", 0700))
	check(home.Root.WriteFile("folder/nested", []byte("data"), 0600))
	check(home.Root.WriteFile("single", []byte("text"), 0600))
	f.post("admin/user", object{"id": uid, "name": "admin", "admin": true, "storageLimit": 8})
	f.usage(8, 8)
	// Hold the mutation lock until both independent workers have claimed
	// their paths. A conflicting request must still wait behind the first.
	names := []string{"folder", "single"}
	before := make([]os.FileInfo, 2)
	var jobs []string
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		for i, name := range names {
			st, err := home.Root.Stat(name)
			check(err)
			before[i] = st
			op := operation{Volume: home.ID, ToVolume: f.vid, Op: "move", Paths: []string{name}}
			job := f.post("jobs", taskRequest{Operation: f.reviewed(op)})
			jobs = append(jobs, job)
			f.taskState(job, "running")
		}
		op := operation{Volume: home.ID, Op: "delete", Paths: []string{"folder/nested"}}
		other := f.post("jobs", taskRequest{Operation: f.reviewed(op)})
		if f.taskInfo(other).State != "queued" {
			t.Fatal("overlapping job started")
		}
		f.call("POST", "jobs/"+other, object{"action": "cancel"}, 200)
	}()
	for i, id := range jobs {
		f.taskState(id, "done")
		result := f.taskInfo(id)
		st, err := os.Stat(f.file(names[i]))
		check(err)
		if !os.SameFile(st, before[i]) || result.Bytes != 0 || result.Undo == "" {
			t.Fatalf("expected atomic move with undo: %+v", result)
		}
		if _, err = home.Root.Stat(names[i]); !os.IsNotExist(err) {
			t.Fatal("source still present", err)
		}
	}
	f.usage(8, 8)
	if _, err := os.Stat(f.file("folder/empty")); err != nil {
		t.Fatal(err)
	}
	if !f.s.exists("SELECT 1 FROM ownership o JOIN files f ON o.fid=f.id WHERE o.uid=? AND f.vid=? AND f.path='folder/nested'", uid, f.vid) {
		t.Fatal("missing nested ownership")
	}
	f.restart()
	for i, id := range jobs {
		var undo struct{ Job string }
		check(json.Unmarshal(f.call("POST", "undo/"+f.taskInfo(id).Undo+"?background=1", nil, 200).Body.Bytes(), &undo))
		f.taskState(undo.Job, "done")
		st, err := home.Root.Stat(names[i])
		check(err)
		if !os.SameFile(st, before[i]) {
			t.Fatal("undo copied", names[i])
		}
	}
	f.usage(8, 8)
}

func TestDriveMoveCharges(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	limit := func(n int) {
		f.post("admin/user", object{"id": uid, "name": "admin", "admin": true, "storageLimit": n})
	}
	check(os.Mkdir(f.file("album"), 0700))
	check(os.WriteFile(f.file("album/own"), []byte("abc"), 0600))
	check(os.WriteFile(f.file("album/other"), []byte("1234"), 0600))
	f.s.tx(func(tx *sql.Tx) {
		attribute(tx, f.vid, "album/own", uid, 3)
		attribute(tx, f.vid, "album/other", "another-account", 4)
	})
	op := f.op("move", "album")
	op.ToVolume = home.ID
	limit(6)
	f.usage(3, 6)
	f.call("POST", "files", op, 413)
	limit(7)
	f.call("POST", "files", op, 200)
	f.usage(7, 7)
	op.Volume, op.ToVolume = op.ToVolume, op.Volume
	run(f.s.db, "UPDATE volumes SET quota=6 WHERE id=?", f.vid)
	f.call("POST", "files", op, 413)
	run(f.s.db, "UPDATE volumes SET quota=7 WHERE id=?", f.vid)
	f.call("PUT", "rules?volume="+f.vid, driveRules{MaxFiles: 1}, 200)
	f.call("POST", "files", op, 413)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Revision: 1, MaxFiles: 2}, 200)
	f.call("POST", "files", op, 200)
	f.usage(7, 7)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Revision: 2, Retention: 7}, 200)
	op.Volume, op.ToVolume = op.ToVolume, op.Volume
	f.call("POST", "files", op, 413)
	limit(14)
	id := f.post("jobs", taskRequest{Operation: f.reviewed(op)})
	f.taskState(id, "done")
	if f.taskInfo(id).Bytes != 7 || f.s.retainedBytes(f.vid) != 7 {
		t.Fatal("retained move lost its original")
	}
	f.usage(14, 14)
}

func TestDriveMoveReplace(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	check(home.Root.WriteFile("item", []byte("after"), 0600))
	before, err := home.Root.Stat("item")
	check(err)
	check(os.WriteFile(f.file("item"), []byte("old"), 0600))
	run(f.s.db, "UPDATE volumes SET quota=5 WHERE id=?", f.vid)
	f.call("PUT", "rules?volume="+f.vid, driveRules{MaxFiles: 1}, 200)
	op := operation{Op: "move", Volume: home.ID, ToVolume: f.vid, Paths: []string{"item"}}
	op = f.reviewed(op)
	op.Decisions = []string{"replace"}
	id := f.post("jobs", taskRequest{Operation: op})
	f.taskState(id, "done")
	after, err := os.Stat(f.file("item"))
	check(err)
	if !os.SameFile(before, after) || f.taskInfo(id).Undo != "" || f.s.exists("SELECT 1 FROM replacements") {
		t.Fatal("replacement lost the incoming identity or retained a stale journal")
	}
	f.usage(5, 0)
}

func TestDriveMoveLinkedAtQuota(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	check(home.Root.WriteFile("original", []byte("data"), 0600))
	check(home.Root.Link("original", "alias"))
	f.post("admin/user", object{"id": uid, "name": "admin", "admin": true, "storageLimit": 8})
	op := operation{Op: "move", Volume: home.ID, ToVolume: f.vid, Paths: []string{"original"}}
	id := f.post("jobs", taskRequest{Operation: f.reviewed(op)})
	f.taskState(id, "done")
	if f.taskInfo(id).Bytes != 4 || f.s.exists("SELECT 1 FROM move_credits UNION ALL SELECT 1 FROM tree_reservations") {
		t.Fatal("expected a verified copy and reservation cleanup")
	}
	check(home.Root.WriteFile("alias", []byte("edit"), 0600))
	if data, err := os.ReadFile(f.file("original")); err != nil || string(data) != "data" {
		t.Fatal("hard link crossed drive boundary", err)
	}
	f.usage(8, 8)
}

// Leave the journal on either side of the atomic syscall, without the
// corresponding metadata transaction. Startup must never replay the rename.
func TestDriveMoveRecovery(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	to := f.s.access(user{Admin: true}, f.vid, All)
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		for _, name := range []string{"before", "after", "recreated"} {
			check(home.Root.Mkdir(name, 0700))
			check(home.Root.WriteFile(name+"/item", []byte("data"), 0600))
			run(f.s.db, "INSERT INTO files VALUES(?,?,?)", token(), home.ID, name+"/item")
			st, err := home.Root.Stat(name)
			check(err)
			f.s.recordDriveRename(*home, to, name, name, st, uid, &replacement{job: token()})
			if name != "before" {
				check(os.Rename(home.Root.Name()+"/"+name, f.file(name)))
			}
			if name == "recreated" {
				check(home.Root.WriteFile(name, []byte("new"), 0600))
			}
		}
	}()
	f.restart()
	if f.s.exists("SELECT 1 FROM drive_renames UNION ALL SELECT 1 FROM replacements") || f.s.exists("SELECT 1 FROM files WHERE vid=? AND path='after/item'", home.ID) {
		t.Fatal("left an unresolved rename or an old source identity")
	}
	for _, name := range []string{"after", "recreated"} {
		if !f.s.exists("SELECT 1 FROM files f JOIN ownership o ON f.id=o.fid WHERE f.vid=? AND f.path=? AND o.uid=?", f.vid, name+"/item", uid) {
			t.Fatal("destination was left unaccounted", name)
		}
	}
	if b, err := home.Root.ReadFile("recreated"); err != nil || string(b) != "new" {
		t.Fatal("touched recreated source", err)
	}
	if b, err := home.Root.ReadFile("before/item"); err != nil || string(b) != "data" {
		t.Fatal("replayed rename", err)
	}
	f.usage(15, 0)
}

func TestDriveMoveReservations(t *testing.T) {
	f := setup(t)
	u := f.s.current(f.request("GET", "me", nil))
	v := f.s.access(u, f.vid, Write)
	f.s.mu.Lock()
	defer f.s.mu.Unlock()
	// A mixed-owner tree is 10 bytes on disk, 7 of which the moving
	// account already owns. A concurrent copy needs all 4 of its bytes.
	n := treeSize{bytes: 10, files: 2, credit: moveCredit{account: 7}}
	first := f.s.reserveTransfer(token(), u, v, "album", n)
	second := f.s.reserveTree(token(), u, v, "other", 4, 1)
	defer f.s.cleanupTransient(v.Root, first, false)
	defer f.s.cleanupTransient(v.Root, second, false)
	c := &resumableCopy{id: first.ID, volume: v.ID}
	f.s.staging = map[string]*resumableCopy{first.ID: c}
	defer delete(f.s.staging, first.ID)
	if got := f.s.pendingDiskBytes(v.ID, second.ID); got != 10 {
		t.Fatal("lost physical reservation", got)
	}
	c.staged.Add(6)
	if got := f.s.pendingDiskBytes(v.ID, second.ID); got != 4 {
		t.Fatal("double counted staged data", got)
	}
	if got := f.s.pendingDiskBytes(v.ID, first.ID); got != 4 {
		t.Fatal("discounted another job", got)
	}
	if got := f.s.accountReservations(u.ID, ""); got != 7 {
		t.Fatal("wrong net account reservation", got)
	}
	if got := f.s.accountReservations(u.ID, second.ID); got != 3 {
		t.Fatal("incorrect ownership offset", got)
	}
}

// A job that reached staging before an upgrade keeps its verified data
// even if a newly submitted move could now use a rename.
func TestDriveMoveResume(t *testing.T) {
	f := setup(t)
	f.s.tasks.shutdown()
	u := f.s.current(f.request("GET", "me", nil))
	home := f.s.openHome(u.ID)
	defer home.Root.Close()
	check(home.Root.WriteFile("clip", []byte("sample"), 0600))
	from, err := home.Root.Stat("clip")
	check(err)
	f.post("admin/user", object{"id": u.ID, "name": "admin", "admin": true, "storageLimit": 6})
	op := operation{Op: "move", Volume: home.ID, ToVolume: f.vid, Paths: []string{"clip"}}
	id := f.post("jobs", taskRequest{Operation: f.reviewed(op)})
	run(f.s.db, "UPDATE background_jobs SET state='running' WHERE id=?", id)
	to := f.s.access(u, f.vid, Write)
	// Older reservations contain the full size and no move credit.
	stage := f.s.reserveTree(token(), u, to, "clip", 6, 1)
	check(os.WriteFile(f.file(stage.part()), []byte("sam"), 0600))
	part, err := os.Stat(f.file(stage.part()))
	check(err)
	c := &resumableCopy{job: &work{id: id, uid: u.ID, s: f.s}, id: stage.ID}
	c.register(from, part)
	f.restart()
	f.taskState(id, "done")
	result := f.taskInfo(id)
	st, err := os.Stat(f.file("clip"))
	check(err)
	if !os.SameFile(part, st) || result.Reused != 3 || result.Bytes != 6 {
		t.Fatalf("checkpoint discarded: %+v", result)
	}
	if data, err := os.ReadFile(f.file("clip")); err != nil || string(data) != "sample" {
		t.Fatal(err)
	}
	if _, err := home.Root.Stat("clip"); !os.IsNotExist(err) {
		t.Fatal("original still present", err)
	}
	f.usage(6, 6)
}

// Simulate the unlocked interval after publication and partway through
// recursive source removal. Only this mover's outgoing paths are excluded.
func TestDriveMoveDuringCleanup(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	for _, p := range []string{"out", "outside"} {
		check(home.Root.Mkdir(p, 0700))
		check(os.Mkdir(f.file(p), 0700))
		for _, name := range []string{p + "/a", p + "/b"} {
			check(home.Root.WriteFile(name, []byte("abc"), 0600))
			check(os.WriteFile(f.file(name), []byte("data"), 0600))
			f.s.tx(func(tx *sql.Tx) { attribute(tx, f.vid, name, uid, 4) })
		}
	}
	f.usage(28, 0)
	private, shared := moveSource{uid, home.ID, "out"}, moveSource{uid, f.vid, "out"}
	f.s.retiring.Store(private, struct{}{})
	f.s.retiring.Store(shared, struct{}{})
	f.s.retiring.Store(moveSource{"another", f.vid, "outside"}, struct{}{})
	f.usage(14, 0)
	check(home.Root.Remove("out/a"))
	check(os.Remove(f.file("out/b")))
	f.usage(14, 0)
	// If cleanup fails, surviving entries count again.
	f.s.retiring.Delete(private)
	f.s.retiring.Delete(shared)
	f.usage(21, 0)
}
