package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func (f *fixture) startHomeJob(path string, in object) string {
	f.Helper()
	w := f.postWhenStorageIdle(path, in)
	if w.Code != 202 {
		f.Fatalf("starting move: %d %s", w.Code, w.Body)
	}
	var result struct{ Job string }
	check(json.Unmarshal(w.Body.Bytes(), &result))
	if result.Job == "" {
		f.Fatal("missing private storage job")
	}
	return result.Job
}

func (f *fixture) homeJob(path string, in object, state string) string {
	f.Helper()
	job := f.startHomeJob(path, in)
	f.taskState(job, state)
	return job
}

func TestPrivateSetup(t *testing.T) {
	root := t.TempDir()
	t.Setenv("LUNARIS_DATA_DIR", filepath.Join(root, "data"))
	t.Setenv("LUNARIS_STORAGE_BASE", root)
	f := fixture{T: t, dir: filepath.Join(root, "shared")}
	private := filepath.Join(root, "private")
	check(os.MkdirAll(f.file("inside"), 0700))
	check(os.Mkdir(private, 0700))
	f.restart()
	defer func() { f.s.Close() }()
	in := object{"token": f.s.SetupToken(), "username": "admin", "password": "a long test secret", "volumes": []rootInput{{"Team", f.dir}}}
	outside := t.TempDir()
	link := filepath.Join(root, "escape")
	check(os.Symlink(outside, link))
	for p, code := range map[string]int{link: 403, f.file("inside"): 400, filepath.Join(root, "data"): 400, filepath.Join(root, "missing"): 400} {
		in["personalBase"] = p
		if got := f.call("POST", "setup", in, code).Header().Get("X-Lunaris-Failed-Index"); got != "-1" {
			t.Fatalf("wrong setup field %q", got)
		}
		if f.s.personalBase() != "" || len(f.s.rows("SELECT 1 FROM volumes")) > 0 {
			t.Fatal("failed setup committed storage")
		}
	}
	in["personalBase"] = private
	f.call("POST", "setup", in, 200)
	probe(t, f.s, "/readyz", 200)
	f.restart()
	f.cookie = f.call("POST", "login", object{"name": "admin", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	vid := f.home()
	if _, err := os.Stat(filepath.Join(private, personalDir, vid)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(f.file(personalDir)); !os.IsNotExist(err) {
		t.Fatal("private files written to first shared drive")
	}
	if strings.Contains(f.call("GET", "me", nil, 200).Body.String(), private) {
		t.Fatal("leaked private path")
	}
	f.call("POST", "admin/volume", object{"name": "Exposed", "root": filepath.Join(private, personalDir)}, 400)
	f.call("POST", "admin/private-storage", object{"root": link, "expectedPersonalBase": canonical(private)}, 403)
	if f.s.personalBase() != canonical(private) {
		t.Fatal("default changed")
	}
}

func TestPrivateLocations(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	before := f.home()
	original := canonical(f.dir)
	// Simulate the schema before configurable storage was introduced.
	run(f.s.db, "DROP TABLE home_locations")
	f.restart()
	next, other := canonical(t.TempDir()), canonical(t.TempDir())
	request := object{"root": next, "expectedPersonalBase": original, "confirm": true, "expectedHomes": 1}
	f.homeJob("admin/private-storage", request, "done")
	f.call("POST", "admin/private-storage", request, 409)
	if f.home() != before || f.s.personalBase() != next {
		t.Fatal("default retargeted existing drive")
	}
	account := object{"name": "member", "password": "a long test secret", "personalBase": other}
	uid := f.post("admin/user", account)
	f.post("admin/user", object{"id": uid, "name": "member"})
	id := f.post("admin/user", object{"name": "reset", "password": "a long test secret", "personalBase": other})
	f.post("admin/user", object{"id": id, "name": "reset", "personalBase": "", "expectedPersonalBase": other})
	if len(f.s.rows("SELECT * FROM homes")) != 1 {
		t.Fatal("provisioned before first sign-in")
	}
	f.restart()
	for name, base := range map[string]string{"member": other, "reset": next} {
		f.cookie = f.call("POST", "login", object{"name": name, "password": "a long test secret"}, 200).Result().Cookies()[0].Value
		vid := f.home()
		if _, err := os.Stat(filepath.Join(base, personalDir, vid)); err != nil {
			t.Fatal(err)
		}
		f.call("POST", "admin/private-storage", request, 403)
		f.call("GET", "files?volume="+before, nil, 403)
		f.cookie = admin
		f.call("GET", "files?volume="+vid, nil, 403)
	}
	f.call("POST", "admin/volume", object{"id": f.vid, "remove": true, "confirm": true}, 200)
	f.restart()
	if f.home() != before {
		t.Fatal("detach broke private drive")
	}
	probe(t, f.s, "/readyz", 200)
	check(os.Rename(other, other+"-offline"))
	defer os.Rename(other+"-offline", other)
	probe(t, f.s, "/readyz", 503)
	if f.home() != before {
		t.Fatal("offline override broke unrelated private drive")
	}
}

func TestPrivateMove(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	vid := f.home()
	from := f.file(filepath.Join(personalDir, vid))
	base := canonical(t.TempDir())
	to := filepath.Join(base, personalDir, vid)
	f.call("PUT", "rules?volume="+vid, driveRules{Retention: 7}, 200)
	check(os.Mkdir(filepath.Join(from, "album"), 0700))
	check(os.WriteFile(filepath.Join(from, "album/file"), []byte("private"), 0600))
	check(os.Link(filepath.Join(from, "album/file"), filepath.Join(from, "second")))
	check(os.WriteFile(filepath.Join(from, "gone"), []byte("deleted"), 0600))
	f.call("POST", "files", operation{Volume: vid, Op: "delete", Paths: []string{"gone"}}, 200)
	trash := f.s.rows("SELECT id FROM retained")[0]["id"].(string)
	var page struct {
		Items    []item
		FolderID string
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+vid+"&path=album", nil, 200).Body.Bytes(), &page))
	_, single := f.shareLink(page.Items[0].ID, "")
	_, folder := f.shareLink(page.FolderID, "")
	edit := object{"id": uid, "name": "admin", "admin": true, "personalBase": base, "expectedPersonalBase": canonical(f.dir)}
	f.call("POST", "admin/user", edit, 409)
	edit["confirm"] = true
	pending := f.upload("pending", []byte("a"))
	pending.Volume = vid
	job := f.post("uploads", pending)
	f.call("POST", "admin/user", edit, 409)
	f.call("DELETE", "uploads/"+job, nil, 200)
	finished := f.post("uploads", pending)
	f.call("PUT", "uploads/"+finished+"/0", []byte("a"), 200)
	f.call("POST", "uploads/"+finished+"/finish", nil, 200)
	check(os.Mkdir(to, 0700))
	f.homeJob("admin/user", edit, "failed")
	check(os.Remove(to))
	check(os.Symlink(base, filepath.Join(from, "bad")))
	f.homeJob("admin/user", edit, "failed")
	check(os.Remove(filepath.Join(from, "bad")))
	f.post("admin/user", object{"name": "duplicate", "password": "a long test secret"})
	edit["name"] = "duplicate"
	f.homeJob("admin/user", edit, "failed")
	if _, err := os.Stat(to); !os.IsNotExist(err) {
		t.Fatal("left staged move after rollback")
	}
	f.call("GET", single+"/download", nil, 200)
	edit["name"] = "admin"
	f.homeJob("admin/user", edit, "done")
	f.call("POST", "admin/user", edit, 409)
	f.restart()
	if f.home() != vid {
		t.Fatal("drive ID changed on move")
	}
	if _, err := os.Stat(from); !os.IsNotExist(err) {
		t.Fatal("source was not retired")
	}
	a, err := os.Stat(filepath.Join(to, "album/file"))
	check(err)
	b, err := os.Stat(filepath.Join(to, "second"))
	check(err)
	if !os.SameFile(a, b) {
		t.Fatal("lost hard links")
	}
	f.call("GET", single+"/download", nil, 200)
	f.call("GET", folder+"/download", nil, 200)
	f.call("POST", "history/"+trash, object{"op": "restore"}, 200)
	f.call("DELETE", "uploads/"+finished, nil, 200)
	if _, err := os.Stat(filepath.Join(to, "pending")); !os.IsNotExist(err) {
		t.Fatal("upload undo did not remove the live file")
	}
	f.usage(22, 0) // The undone byte still counts in Trash.
	edit["personalBase"] = ""
	edit["expectedPersonalBase"] = base
	edit["expectedDefault"] = canonical(f.dir)
	f.homeJob("admin/user", edit, "done")
	if data, err := os.ReadFile(filepath.Join(from, "gone")); err != nil || string(data) != "deleted" {
		t.Fatal("reset lost restored file", err)
	}
	f.call("GET", single+"/download", nil, 200)
}

func TestDefaultMovesOnlyInheritedHomes(t *testing.T) {
	f := setup(t)
	original := canonical(f.dir)
	next := canonical(t.TempDir())
	admin := f.cookie
	homes := map[string]string{"admin": f.home()}
	for _, name := range []string{"inherited", "override", "removed"} {
		body := object{"name": name, "password": "a temporary password"}
		// Explicitly selecting today's default pins this account to that disk.
		if name == "override" {
			body["personalBase"] = original
		}
		uid := f.post("admin/user", body)
		f.cookie = f.call("POST", "login", object{"name": name, "password": "a temporary password"}, 200).Result().Cookies()[0].Value
		homes[name] = f.home()
		f.cookie = admin
		if name == "inherited" {
			f.post("admin/user", object{"id": uid, "name": name, "disabled": true})
		} else if name == "removed" {
			f.post("admin/user", object{"id": uid, "remove": true})
		}
	}
	file := func(base, name string) string { return filepath.Join(base, personalDir, homes[name], "note") }
	for name := range homes {
		check(os.WriteFile(file(original, name), []byte(name), 0600))
	}
	f.restart()
	in := object{"root": next, "expectedPersonalBase": original, "expectedHomes": 2}
	reject := func(reason string) {
		t.Helper()
		w := f.postWhenStorageIdle("admin/private-storage", in)
		if w.Code != 409 || !strings.Contains(w.Body.String(), reason) {
			t.Fatalf("expected conflict %q, got %d: %s", reason, w.Code, w.Body)
		}
	}
	reject("Confirm moving the existing private files")
	in["confirm"] = true
	in["expectedHomes"] = 1
	reject("The accounts using this location changed")
	in["expectedHomes"] = 2
	// A conflict on the last home must roll back the entire batch.
	last := f.s.rows("SELECT h.vid FROM homes h JOIN home_locations b ON h.uid=b.uid JOIN users u ON u.id=h.uid WHERE b.custom=0 ORDER BY h.uid DESC")[0]["vid"].(string)
	collision := filepath.Join(next, personalDir, last)
	check(os.Mkdir(collision, 0700))
	f.homeJob("admin/private-storage", in, "failed")
	if f.s.personalBase() != original || f.home() != homes["admin"] {
		t.Fatal("partial default update")
	}
	if entries, err := os.ReadDir(filepath.Join(next, personalDir)); err != nil || len(entries) != 1 || entries[0].Name() != last {
		t.Fatal("stale copy after rollback", entries, err)
	}
	check(os.Remove(collision))
	f.homeJob("admin/private-storage", in, "done")
	f.restart()
	if f.s.personalBase() != next || f.home() != homes["admin"] {
		t.Fatal("lost move on restart")
	}
	for name := range homes {
		base, absent := next, original
		if name == "override" || name == "removed" {
			base, absent = absent, base
		}
		if body, err := os.ReadFile(file(base, name)); err != nil || string(body) != name {
			t.Fatal(name, err)
		}
		if _, err := os.Stat(file(absent, name)); !os.IsNotExist(err) {
			t.Fatal("unexpected second location", name)
		}
	}
	f.call("POST", "admin/volume", object{"id": f.vid, "remove": true, "confirm": true}, 200)
	f.restart()
	f.cookie = f.call("POST", "login", object{"name": "override", "password": "a temporary password"}, 200).Result().Cookies()[0].Value
	if f.home() != homes["override"] {
		t.Fatal("shared drive detach broke override")
	}
}

func TestPrivateMoveIsolation(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	vid := f.home()
	base, next := canonical(f.dir), canonical(t.TempDir())
	count := 1
	func() {
		// Hold a reservation while other requests run.
		change := f.s.prepareHomeChange("", false, next, &base, nil, &count, true)
		defer change.close()
		probe(t, f.s, "/readyz", 503)
		f.call("GET", "files?volume="+vid, nil, 403)
		f.call("GET", "files?volume="+f.vid, nil, 200)
		f.call("POST", "admin/user", object{"id": uid, "name": "admin", "admin": true}, 409)
		f.call("POST", "admin/volume", object{"id": f.vid, "remove": true, "confirm": true}, 409)
	}()
	probe(t, f.s, "/readyz", 200)
	f.call("GET", "files?volume="+vid, nil, 200)
	if f.s.personalBase() != base || len(f.s.rows("SELECT 1 FROM home_copies")) != 0 {
		t.Fatal("aborted move did not release the original drive")
	}
}

func TestInterruptedPrivateCopy(t *testing.T) {
	f := setup(t)
	vid := f.home()
	base := canonical(t.TempDir())
	for _, published := range []bool{false, true} {
		dest := f.s.prepareBase(base, f.s.locations(""))
		tmp := filepath.Join(personalDir, copyStage(token()))
		check(dest.root.Mkdir(tmp, 0700))
		info, err := dest.root.Lstat(tmp)
		check(err)
		run(f.s.db, "INSERT INTO home_copies VALUES(?,?,?,?,?)", vid, base, dest.marker, tmp, linkIdentity(info))
		target := filepath.Join(personalDir, vid)
		if published {
			check(dest.root.Rename(tmp, target))
			check(dest.root.Mkdir(tmp, 0700))
		}
		f.restart()
		if f.home() != vid || len(f.s.rows("SELECT * FROM home_copies")) != 0 {
			t.Fatal("lost original drive or journal not cleared")
		}
		if _, err := dest.root.Lstat(target); !os.IsNotExist(err) {
			t.Fatal("uncommitted copy survived")
		}
		st, err := dest.root.Lstat(tmp)
		if published && (err != nil || os.SameFile(st, info)) || !published && !os.IsNotExist(err) {
			t.Fatal("wrong staging directory cleaned up")
		}
		dest.root.Close()
	}
}

func TestPrivateStorageJob(t *testing.T) {
	f := setup(t)
	vid := f.home()
	uid := f.s.current(f.request("GET", "me", nil)).ID
	base := canonical(f.dir)
	next := canonical(t.TempDir())
	doc := f.file(filepath.Join(personalDir, vid, "sensitive.txt"))
	check(os.WriteFile(doc, nil, 0600))
	const size = 16 << 20
	check(os.Truncate(doc, size))
	body := object{"id": uid, "name": "edited", "admin": true, "personalBase": next, "expectedPersonalBase": base, "confirm": true}
	job := f.startHomeJob("admin/user", body)
	func() {
		// Pause the commit. Progress and cancellation must not need the
		// filesystem mutation lock, even after the last byte was copied.
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		for end := time.Now().Add(8 * time.Second); ; time.Sleep(10 * time.Millisecond) {
			data := f.call("GET", "jobs?admin=1", nil, 200).Body
			var jobs []struct {
				ID, Kind, Phase, State string
				Size, Bytes, Total     int64
			}
			check(json.Unmarshal(data.Bytes(), &jobs))
			if len(jobs) != 1 || jobs[0].ID != job || jobs[0].Kind != homeJobKind || jobs[0].State != "running" {
				t.Fatal(data)
			}
			if strings.Contains(data.String(), "sensitive.txt") || strings.Contains(data.String(), next) || strings.Contains(data.String(), "edited") {
				t.Fatal("job disclosed private paths or pending account edits")
			}
			if jobs[0].Phase == "verifying" && jobs[0].Size == size && jobs[0].Bytes == size && jobs[0].Total == 1 {
				break
			}
			if time.Now().After(end) {
				t.Fatal("no progress", data)
			}
		}
		f.call("POST", "jobs/"+job, object{"action": "cancel"}, 200)
	}()
	f.taskState(job, "cancelled")
	f.call("POST", "jobs/"+job, object{"action": "retry"}, 409)
	if f.home() != vid || f.s.current(f.request("GET", "me", nil)).Name != "admin" || len(f.s.rows("SELECT * FROM home_copies")) != 0 {
		t.Fatal("cancelled move changed account or left staged data")
	}
	if _, err := os.Stat(doc); err != nil {
		t.Fatal("lost original", err)
	}
	if entries, err := os.ReadDir(filepath.Join(next, personalDir)); err != nil || len(entries) != 0 {
		t.Fatal("staged copy left at destination", entries, err)
	}
	job = f.homeJob("admin/user", body, "done")
	f.restart()
	if f.home() != vid || f.s.current(f.request("GET", "me", nil)).Name != "edited" {
		t.Fatal("account and private storage did not commit together")
	}
	f.taskState(job, "done")
	if strings.Contains(f.call("GET", "jobs", nil, 200).Body.String(), job) {
		t.Fatal("private jobs visible in personal transfer list")
	}
	f.call("POST", "jobs/"+job, object{"action": "cancel"}, 409)
	f.call("POST", "jobs/"+job, object{"action": "dismiss"}, 200)
}

func TestPrivateJobRecovery(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	for _, phase := range []string{"copying", "cleanup"} {
		run(f.s.db, `INSERT INTO background_jobs(id,uid,kind,state,label,spec,created,updated,total)
 VALUES(?,?,'private-storage','running','Default location',json_object('phase',?),?,?,1)`, phase, uid, phase, now(), now())
	}
	f.restart()
	f.taskState("copying", "failed")
	f.taskState("cleanup", "done")
	f.call("POST", "jobs/copying", object{"action": "retry"}, 409)
}
