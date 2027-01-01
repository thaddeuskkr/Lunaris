package server

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func (f *fixture) home() string {
	f.Helper()
	var me struct {
		Volumes      []volume
		StorageLimit int64
	}
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
	var id string
	for _, v := range me.Volumes {
		if v.Personal {
			if id != "" || v.Name != "Private files" || v.Rights != All || v.Quota != me.StorageLimit {
				f.Fatal("invalid personal volume", v)
			}
			id = v.ID
		}
	}
	if id == "" {
		f.Fatal("missing personal volume")
	}
	return id
}

func (f *fixture) usage(used, limit int64) {
	f.Helper()
	var got struct {
		Used, Limit, Total int64
		Available          *int64
	}
	check(json.Unmarshal(f.call("GET", "usage", nil, 200).Body.Bytes(), &got))
	if got.Used != used || got.Limit != limit || got.Total <= 0 || limit > 0 && got.Total != limit {
		f.Fatalf("usage %+v, want %d of %d", got, used, limit)
	}
	if limit == 0 {
		if got.Available == nil || *got.Available < 0 || *got.Available > got.Total {
			f.Fatalf("invalid available disk space for unlimited account: %+v", got)
		}
	} else if got.Available != nil {
		f.Fatal("disk space should not be exposed for a capped account")
	}
}

func TestUsageDisk(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	private := f.home()
	shared := "usage?volume=" + f.vid
	read := func(path string) object {
		t.Helper()
		var result object
		check(json.Unmarshal(f.call("GET", path, nil, 200).Body.Bytes(), &result))
		return result
	}
	if got := read(shared); got["volume"] != f.vid || got["available"] == nil {
		t.Fatalf("shared disk missing: %+v", got)
	}
	if got := read("usage?volume=" + private); got["volume"] != nil || got["available"] == nil {
		t.Fatalf("private disk mislabeled: %+v", got)
	}
	uid := f.post("admin/user", object{"name": "reader", "password": "reader password"})
	member := f.call("POST", "login", object{"name": "reader", "password": "reader password"}, 200).Result().Cookies()[0].Value
	f.cookie = member
	f.call("GET", "usage?volume="+private, nil, 403)
	f.call("GET", shared, nil, 403)
	f.cookie = admin
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List}, 200)
	f.cookie = member
	if got := read(shared); got["volume"] != f.vid {
		t.Fatalf("wrong disk: %+v", got)
	}
	f.cookie = admin
	f.post("admin/user", object{"id": uid, "name": "reader", "storageLimit": 100})
	f.cookie = member
	if got := read(shared); got["total"] != float64(100) || got["available"] != nil || got["volume"] != nil {
		t.Fatalf("account quota replaced by disk: %+v", got)
	}
}

func TestSharedDriveDisplayName(t *testing.T) {
	f := setup(t)
	checkNames := func(want map[string]string) {
		t.Helper()
		var me struct{ Volumes []volume }
		check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
		for _, v := range me.Volumes {
			if v.Personal {
				continue
			}
			if v.Name != want[v.ID] {
				t.Fatalf("shared drive %s displayed as %q, want %q", v.ID, v.Name, want[v.ID])
			}
			delete(want, v.ID)
		}
		if len(want) > 0 {
			t.Fatalf("missing drives %v", want)
		}
	}
	checkNames(map[string]string{f.vid: "Shared storage"})
	other := f.post("admin/volume", object{"name": "Shared storage", "root": t.TempDir()})
	checkNames(map[string]string{f.vid: "Shared storage (2)", other: "Shared storage"})
	conflict := f.post("admin/volume", object{"name": "Private files", "root": t.TempDir()})
	checkNames(map[string]string{f.vid: "Shared storage (2)", other: "Shared storage", conflict: "Shared storage (3)"})
	if got := f.s.rows("SELECT name FROM volumes WHERE id=?", f.vid)[0]["name"]; got != "My files" {
		t.Fatalf("configured name changed to %v", got)
	}
}

func TestPersonalStorage(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	own := f.home()
	f.usage(0, 0)
	uid := f.post("admin/user", object{"name": "member", "password": "long password"})
	if len(f.s.rows("SELECT 1 FROM homes WHERE uid=?", uid)) != 0 {
		t.Fatal("provisioned before sign-in")
	}
	f.cookie = f.call("POST", "login", object{"name": "member", "password": "long password"}, 200).Result().Cookies()[0].Value
	home := f.home()
	f.call("GET", "files?volume="+own, nil, 403)
	f.call("GET", "files?volume="+f.vid, nil, 403)
	f.call("GET", "usage", nil, 200)
	f.call("POST", "files", operation{Volume: home, Op: "create", Paths: []string{"private"}}, 200)
	f.cookie = admin
	f.call("GET", "files?volume="+home, nil, 403)
	f.call("POST", "admin/grant", object{"id": home, "principal": uid, "rights": All}, 403)
	f.call("POST", "admin/volume", object{"id": home, "remove": true, "confirm": true}, 404)
	f.call("GET", "files?volume="+f.vid+"&path="+personalDir, nil, 400)
	f.call("POST", "files", f.op("delete", personalDir), 400)
	location := filepath.Join(f.dir, personalDir, home)
	f.call("POST", "admin/volume", object{"name": "Exposed", "root": location}, 400)
	f.post("admin/user", object{"id": uid, "name": "renamed"})
	f.restart()
	f.cookie = f.call("POST", "login", object{"name": "renamed", "password": "long password"}, 200).Result().Cookies()[0].Value
	if f.home() != home {
		t.Fatal("home changed on rename or restart")
	}
	f.cookie = admin
	f.post("admin/user", object{"id": uid, "remove": true})
	f.post("admin/user", object{"name": "renamed", "password": "long password"})
	f.cookie = f.call("POST", "login", object{"name": "renamed", "password": "long password"}, 200).Result().Cookies()[0].Value
	if f.home() == home {
		t.Fatal("reused deleted account's storage")
	}
	_, e := os.Stat(filepath.Join(location, "private"))
	check(e)
}

func TestLimitInheritance(t *testing.T) {
	f := setup(t)
	c := *f.s.settings.Load()
	c.DefaultStorageLimit = -1
	f.call("PUT", "admin/settings", c, 400)
	c.DefaultStorageLimit = 20
	f.call("PUT", "admin/settings", c, 200)
	f.usage(0, 20)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	group := f.post("admin/group", object{"name": "One", "storageLimit": 50})
	other := f.post("admin/group", object{"name": "Two", "storageLimit": 30})
	user := object{"id": uid, "name": "admin", "admin": true, "groups": []string{group, other}}
	f.post("admin/user", user)
	f.usage(0, 30)
	user["storageLimit"] = 0
	f.post("admin/user", user)
	f.usage(0, 0)
	user["storageLimit"] = 11
	f.post("admin/user", user)
	f.restart()
	f.usage(0, 11)
	user["storageLimit"] = -1
	f.call("POST", "admin/user", user, 400)
	user["storageLimit"] = nil
	f.post("admin/user", user)
	f.usage(0, 30)
	f.post("admin/group", object{"id": other, "name": "Two", "storageLimit": 0})
	f.usage(0, 50)
	f.post("admin/group", object{"id": group, "name": "One", "remove": true})
	f.usage(0, 0)
	f.post("admin/group", object{"id": other, "name": "Two", "storageLimit": nil})
	f.usage(0, 20)
}

func TestAccountQuotaAcrossVolumes(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	set := func(limit int) {
		f.post("admin/user", object{"id": uid, "name": "admin", "admin": true, "storageLimit": limit})
	}
	set(8)
	shared := f.vid
	home := f.home()
	a := []byte("1234")
	upload := func(name string) string {
		path := "uploads/" + f.post("uploads", f.upload(name, a))
		f.call("PUT", path+"/0", a, 200)
		f.call("POST", path+"/finish", nil, 200)
		return path
	}
	upload("shared")
	f.usage(4, 8)
	f.vid = home
	m := f.upload("mine", a)
	id := f.post("uploads", m)
	checkReserved := func(want int64) {
		t.Helper()
		var result struct{ Reserved int64 }
		check(json.Unmarshal(f.call("GET", "usage", nil, 200).Body.Bytes(), &result))
		if result.Reserved != want {
			t.Fatalf("reserved %d, want %d", result.Reserved, want)
		}
	}
	checkReserved(4)
	f.vid = shared
	f.call("POST", "uploads", f.upload("extra", []byte("a")), 413)
	set(7)
	f.call("POST", "uploads?resume="+id, m, 413)
	f.call("PUT", "uploads/"+id+"/0", a, 413)
	set(8)
	f.call("PUT", "uploads/"+id+"/0", a, 200)
	set(3)
	f.call("POST", "uploads/"+id+"/finish", nil, 413)
	f.call("POST", "uploads", f.upload("empty"), 413)
	set(8)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	f.restart()
	checkReserved(0)
	f.usage(8, 8)
	f.call("POST", "files", f.op("mkdir", "folder"), 200)
	cp := f.op("copy", "shared")
	cp.To = "folder"
	f.call("POST", "files", cp, 413)
	f.call("DELETE", "uploads/"+id, nil, 200)
	f.usage(4, 8)
	f.call("POST", "files", cp, 200)
	f.usage(8, 8)
	rename := f.op("rename", "folder")
	rename.Name = "moved"
	f.call("POST", "files", rename, 200)
	f.call("POST", "files", f.op("delete", "moved", "shared"), 200)
	f.usage(0, 8)
	f.vid = home
	var wg sync.WaitGroup
	codes := make(chan int, 2)
	for _, name := range []string{"one", "two"} {
		wg.Go(func() {
			w := httptest.NewRecorder()
			f.s.ServeHTTP(w, f.request("POST", "uploads", f.upload(name, []byte("12345"))))
			codes <- w.Code
		})
	}
	wg.Wait()
	if a, b := <-codes, <-codes; a+b != 613 {
		t.Fatal(a, b)
	}
}

func TestStorageUpgradeAndExternalChanges(t *testing.T) {
	f := setup(t)
	for _, name := range []string{"intact", "changed", "missing"} {
		id := f.post("uploads", f.upload(name, []byte(name)))
		f.call("PUT", "uploads/"+id+"/0", []byte(name), 200)
		f.call("POST", "uploads/"+id+"/finish", nil, 200)
	}
	check(os.WriteFile(f.file("changed"), []byte("external edit"), 0600))
	check(os.Remove(f.file("missing")))
	run(f.s.db, "DELETE FROM settings WHERE key='ownership'")
	run(f.s.db, "DROP TABLE ownership")
	run(f.s.db, "DELETE FROM files")
	f.restart()
	f.usage(6, 0)
	check(os.WriteFile(f.file("intact"), []byte("modified"), 0600))
	f.usage(8, 0)
	check(os.Remove(f.file("intact")))
	f.usage(0, 0)
	home := f.home()
	check(os.WriteFile(f.file(filepath.Join(personalDir, home, "draft")), []byte("draft"), 0600))
	f.usage(5, 0)
	c := *f.s.settings.Load()
	c.DefaultStorageLimit = 4
	f.call("PUT", "admin/settings", c, 200)
	f.call("POST", "uploads", f.upload("over", []byte("a")), 413)
	f.usage(5, 4)
	f.call("POST", "files", operation{Op: "delete", Volume: home, Paths: []string{"draft"}}, 200)
	f.usage(0, 4)
}

func TestSharedFileOwnership(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	uid := f.post("admin/user", object{"name": "member", "password": "long password", "storageLimit": 3})
	f.post("admin/grant", object{"id": f.vid, "principal": uid, "rights": All})
	id := f.post("uploads", f.upload("shared", []byte("initial")))
	f.call("PUT", "uploads/"+id+"/0", []byte("initial"), 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	f.usage(7, 0)
	f.cookie = f.call("POST", "login", object{"name": "member", "password": "long password"}, 200).Result().Cookies()[0].Value
	f.usage(0, 3)
	m := f.upload("shared", []byte("new"))
	m.Policy = "replace"
	id = f.post("uploads", m)
	f.call("PUT", "uploads/"+id+"/0", []byte("new"), 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	f.usage(3, 3)
	f.vid = f.home()
	f.call("POST", "uploads", f.upload("too big", []byte("a")), 413)
	f.cookie = admin
	f.usage(0, 0)
}

func TestPersonalStorageUnavailable(t *testing.T) {
	f := setup(t)
	home := f.home()
	c := *f.s.settings.Load()
	c.DefaultStorageLimit = 10
	f.call("PUT", "admin/settings", c, 200)
	root := f.file(filepath.Join(personalDir, home))
	check(os.Rename(root, root+"-offline"))
	f.call("GET", "me", nil, 200)
	f.call("GET", "admin", nil, 200)
	f.call("GET", "usage", nil, 409)
	f.call("GET", "files?volume="+home, nil, 403)
	f.call("POST", "uploads", f.upload("example", []byte("a")), 409)
	check(os.Rename(root+"-offline", root))
	f.usage(0, 10)
	// Simulate an upgrade with no enabled volumes and an existing admin.
	run(f.s.db, "DELETE FROM homes")
	run(f.s.db, "DELETE FROM volumes WHERE id=?", home)
	run(f.s.db, "DELETE FROM settings WHERE key='personalBase'")
	run(f.s.db, "UPDATE volumes SET enabled=0")
	f.cookie = f.call("POST", "login", object{"name": "admin", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	f.call("GET", "me", nil, 200)
	f.post("admin/volume", object{"id": f.vid, "name": "My files", "root": canonical(f.dir)})
	if f.home() == home {
		t.Fatal("adopted an unclaimed directory")
	}
}
