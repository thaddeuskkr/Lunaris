package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestDriveHistory(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	list := "history?volume=" + f.vid
	route := "rules?volume=" + f.vid
	check(os.WriteFile(f.file("no-history"), nil, 0600))
	f.call("POST", "files", f.op("delete", "no-history"), 200)
	if len(f.s.rows("SELECT 1 FROM retained")) != 0 {
		t.Fatal("unexpected retention by default")
	}
	f.call("PUT", route, driveRules{Retention: 7}, 200)
	login := func(name string) (string, string) {
		f.cookie = admin
		uid := f.post("admin/user", object{"name": name, "password": "a long test secret"})
		f.post("admin/grant", object{"id": f.vid, "principal": uid, "rights": All})
		return uid, f.call("POST", "login", object{"name": name, "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	}
	uid, a := login("actor")
	_, b := login("other")
	f.cookie = a
	check(os.WriteFile(f.file("notes"), []byte("old"), 0600))
	check(os.Link(f.file("notes"), f.file("another")))
	m := f.upload("notes", []byte("new"))
	m.Policy = "replace"
	id := f.post("uploads", m)
	f.call("PUT", "uploads/"+id+"/0", []byte("new"), 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	check(os.WriteFile(f.file("another"), []byte("changed"), 0600))
	var page struct {
		Items []struct{ ID, Kind, Path string }
	}
	history := func(n int) {
		t.Helper()
		check(json.Unmarshal(f.call("GET", list, nil, 200).Body.Bytes(), &page))
		if len(page.Items) != n {
			t.Fatalf("history %+v, want %d", page, n)
		}
	}
	history(1)
	version := page.Items[0]
	if version.Kind != "version" || f.s.retainedBytes(f.vid) != 3 {
		t.Fatal(version)
	}
	f.restart()
	history(1)
	f.cookie = b
	history(0)
	f.call("POST", "history/"+version.ID, object{"op": "restore"}, 403)
	f.call("POST", "history/"+version.ID, object{"op": "purge"}, 403)
	f.cookie = admin
	history(1)
	f.post("admin/grant", object{"id": f.vid, "principal": uid, "rights": List | Read})
	f.cookie = a
	f.call("POST", "history/"+version.ID, object{"op": "restore"}, 403)
	f.cookie = admin
	f.call("PUT", route, driveRules{Revision: 1, Retention: 7, Folders: []folderRule{{Path: "notes", Principal: uid, Rights: List}}}, 200)
	f.cookie = a
	history(0)
	f.cookie = admin
	f.call("POST", "history/"+version.ID, object{"op": "restore"}, 200)
	for p, want := range map[string]string{"notes": "new", "notes (restored 1)": "old"} {
		data, e := os.ReadFile(f.file(p))
		check(e)
		if string(data) != want {
			t.Fatal("lost bytes", p)
		}
	}
	check(os.Mkdir(f.file("folder"), 0700))
	check(os.WriteFile(f.file("folder/a"), []byte("a"), 0600))
	f.call("POST", "files", f.op("delete", "folder"), 200)
	f.call("POST", "files", f.op("delete", "notes"), 200)
	history(2)
	f.call("POST", "admin/volume", object{"id": f.vid, "remove": true, "confirm": true}, 409)
	f.call("PUT", route, driveRules{Revision: 2}, 200)
	for _, item := range page.Items {
		op := "restore"
		if item.Path == "notes" {
			op = "purge"
		}
		f.call("POST", "history/"+item.ID, object{"op": op}, 200)
	}
	_, e := os.Stat(f.file("folder/a"))
	check(e)
	history(0)
	if f.s.retainedBytes(f.vid) != 0 {
		t.Fatal("retained quota leaked")
	}
}

func TestHistoryRecoveryAndFavourites(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	check(os.WriteFile(f.file("starred"), []byte("bytes"), 0600))
	list := "files?volume=" + f.vid
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", list, nil, 200).Body.Bytes(), &page))
	id := page.Items[0].ID
	f.call("PUT", "favourites", object{"ids": []string{id}}, 200)
	f.call("POST", "files", operation{Op: "rename", Volume: f.vid, Name: "renamed", Paths: []string{"starred"}}, 200)
	if !strings.Contains(f.call("GET", "favourites", nil, 200).Body.String(), "renamed") {
		t.Fatal("favourite lost on rename")
	}
	v := f.s.volumes(user{Admin: true})[0]
	st := v.inspect("renamed", false)
	h := f.s.planHistory(v, "renamed", "guest", "trash", "deleting", "", st, st.Size())
	renameNew(v, "renamed", vault(h))
	f.restart()
	f.s.sweepHistory()
	if f.s.retainedBytes(v.ID) != 5 || strings.Contains(f.call("GET", "favourites", nil, 200).Body.String(), "renamed") {
		t.Fatal("failed to finish deletion")
	}
	v = f.s.volumes(user{Admin: true})[0]
	run(f.s.db, "UPDATE retained SET dest='renamed',state='restoring' WHERE id=?", h)
	renameNew(v, vault(h), "renamed")
	f.restart()
	f.s.sweepHistory()
	if f.s.retainedBytes(v.ID) != 0 {
		t.Fatal("failed to finish restore")
	}
	f.call("POST", "files", f.op("delete", "renamed"), 200)
	run(f.s.db, "UPDATE retained SET expires=0")
	f.s.sweepHistory()
	if len(f.s.rows("SELECT 1 FROM retained")) != 0 {
		t.Fatal("expiry failed")
	}
}
