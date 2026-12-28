package server

import (
	"os"
	"strings"
	"testing"
)

func TestTrashSnapshots(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	check(os.MkdirAll(f.file("folder/nested"), 0700))
	check(os.WriteFile(f.file("outside"), []byte("original"), 0600))
	check(os.WriteFile(f.file("folder/plain"), []byte("plain"), 0600))
	check(os.WriteFile(f.file("elsewhere"), []byte("untouched"), 0600))
	check(os.Symlink("../elsewhere", f.file("folder/alias")))
	plain, err := os.Stat(f.file("folder/plain"))
	check(err)
	for _, p := range []string{"single", "folder/nested/item", "folder/top"} {
		check(os.Link(f.file("outside"), f.file(p)))
	}
	before, err := os.Stat(f.file("outside"))
	check(err)
	f.call("POST", "files", f.op("delete", "single"), 200)
	f.call("POST", "files", f.op("delete", "folder"), 200)
	check(os.WriteFile(f.file("outside"), []byte("edited externally"), 0600))
	f.call("POST", "index", object{"volume": f.vid, "check": true}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='outside' AND content<>''", f.vid)
	f.restart()
	if f.s.retainedBytes(f.vid) != 3*before.Size()+plain.Size() {
		t.Fatal("incorrect logical history size")
	}
	for _, p := range []string{"single", "folder"} {
		var id string
		check(f.s.db.QueryRow("SELECT id FROM retained WHERE path=? AND kind='trash' AND state='stored'", p).Scan(&id))
		f.call("POST", "history/"+id, object{"op": "restore"}, 200)
	}
	for _, p := range []string{"single", "folder/nested/item", "folder/top"} {
		body, err := os.ReadFile(f.file(p))
		check(err)
		st, err := os.Stat(f.file(p))
		check(err)
		if string(body) != "original" || os.SameFile(before, st) || !st.ModTime().Equal(before.ModTime()) || linkCount(st) != 1 {
			t.Fatal("restored linked file changed", p)
		}
	}
	restored, err := os.Stat(f.file("folder/plain"))
	check(err)
	if !os.SameFile(plain, restored) {
		t.Fatal("unnecessary copy")
	}
	if p, err := os.Readlink(f.file("folder/alias")); err != nil || p != "../elsewhere" {
		t.Fatal("symlink followed or changed")
	}
	if f.s.retainedBytes(f.vid) != 0 || f.s.exists("SELECT 1 FROM trash_snapshots") {
		t.Fatal("retention leaked")
	}
}

func TestTrashSnapshotRecovery(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	v := f.s.access(user{Admin: true}, f.vid, All)
	// Simulate interruption on both sides of the vault rename and after
	// installing a snapshot but before committing the new retained stamp.
	ids := map[string]string{}
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		for _, p := range []string{"before", "moved", "installed"} {
			check(os.WriteFile(f.file(p), []byte("saved"), 0600))
			check(os.Link(f.file(p), f.file(p+"-other")))
			st := v.inspect(p, false)
			id := f.s.planHistory(v, p, "guest", "trash", "deleting", "", st, st.Size())
			ids[p] = id
			f.s.stageTrash(t.Context(), v, id, p, st)
			if p == "before" {
				continue
			}
			renameNew(v, p, vault(id))
			if p == "installed" {
				f.s.installTrashSnapshots(v, id)
			}
			check(os.WriteFile(f.file(p+"-other"), []byte("changed through link"), 0600))
		}
	}()
	f.restart()
	f.s.sweepHistory()
	if f.s.exists("SELECT 1 FROM retained WHERE id=?", ids["before"]) || f.s.exists("SELECT 1 FROM trash_snapshots") {
		t.Fatal("stale journals")
	}
	for _, p := range []string{"moved", "installed"} {
		f.call("POST", "history/"+ids[p], object{"op": "restore"}, 200)
	}
	for p := range ids {
		b, err := os.ReadFile(f.file(p))
		if err != nil || string(b) != "saved" {
			t.Fatal("lost file", p, err)
		}
	}
	entries, err := os.ReadDir(f.dir)
	check(err)
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), stage+"-trash-") {
			t.Fatal("orphaned snapshot")
		}
	}
}

func TestTrashSnapshotFailure(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	check(os.WriteFile(f.file("original"), []byte("important"), 0600))
	check(os.Link(f.file("original"), f.file("other")))
	run(f.s.db, `CREATE TRIGGER reject_snapshot BEFORE UPDATE ON trash_snapshots BEGIN SELECT RAISE(ABORT,'snapshot failure'); END`)
	f.call("POST", "files", f.op("delete", "original"), 500)
	a, err := os.Stat(f.file("original"))
	check(err)
	b, err := os.Stat(f.file("other"))
	check(err)
	if !os.SameFile(a, b) || f.s.exists("SELECT 1 FROM retained") || f.s.exists("SELECT 1 FROM trash_snapshots") {
		t.Fatal("failed snapshot changed originals or history")
	}
}
