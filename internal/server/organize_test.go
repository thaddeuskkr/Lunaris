package server

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"strings"
	"testing"
)

func TestCrossDriveOrganizing(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	check(os.MkdirAll(f.file("folder/sub"), 0700))
	check(os.MkdirAll(f.file("folder/empty"), 0700))
	check(os.WriteFile(f.file("folder/sub/readme.txt"), []byte("hello"), 0600))
	check(os.WriteFile(f.file("image.jpg"), []byte("image"), 0600))
	check(home.Root.Mkdir("dest", 0700))
	op := operation{Volume: f.vid, Op: "copy", ToVolume: home.ID, To: "dest", Paths: []string{"folder", "image.jpg"}}
	f.call("POST", "files", op, 200)
	checkText := func(name, want string) {
		t.Helper()
		data, e := home.Root.ReadFile(name)
		check(e)
		if string(data) != want {
			t.Fatal(name, string(data))
		}
	}
	checkText("dest/folder/sub/readme.txt", "hello")
	checkText("dest/image.jpg", "image")
	_, e := home.Root.Stat("dest/folder/empty")
	check(e)
	f.usage(10, 0)
	op.Op = "move"
	f.call("POST", "files", op, 409)
	_, e = os.Stat(f.file("folder/sub/readme.txt"))
	check(e)
	op.To = ""
	f.call("POST", "files", op, 200)
	if _, e = os.Stat(f.file("folder")); !errors.Is(e, fs.ErrNotExist) {
		t.Fatal("source folder retained", e)
	}
	checkText("folder/sub/readme.txt", "hello")
	checkText("image.jpg", "image")
	f.usage(20, 0)
	op.ToVolume, op.Volume = op.Volume, op.ToVolume
	f.call("POST", "files", op, 200)
	if _, e = home.Root.Stat("folder"); !errors.Is(e, fs.ErrNotExist) {
		t.Fatal("source retained", e)
	}
	f.usage(20, 0)
	op.ToVolume, op.Volume = op.Volume, op.ToVolume
	check(os.Symlink("../image.jpg", f.file("folder/alias")))
	f.call("POST", "files", op, 403)
	_, e = os.Stat(f.file("folder/alias"))
	check(e)
	if _, e = home.Root.Stat("folder"); !errors.Is(e, fs.ErrNotExist) {
		t.Fatal("partial destination published", e)
	}
	check(os.Remove(f.file("folder/alias")))
	op.Op = "delete"
	f.call("POST", "files", op, 400)
	op.Op = "copy"
	f.post("admin/user", object{"id": uid, "name": "admin", "admin": true, "storageLimit": 22})
	f.call("POST", "files", op, 413)
	if _, e = home.Root.Stat("folder"); !errors.Is(e, fs.ErrNotExist) {
		t.Fatal("quota failure left destination", e)
	}
}

func TestOrganizingPermissions(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	uid := f.post("admin/user", object{"name": "member", "password": "a test account password"})
	member := f.call("POST", "login", object{"name": "member", "password": "a test account password"}, 200).Result().Cookies()[0].Value
	home := f.s.openHome(uid)
	defer home.Root.Close()
	grant := func(rights int) {
		f.cookie = admin
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": rights}, 200)
		f.cookie = member
	}
	for _, p := range []string{"copy.txt", "move.txt", "rename.txt"} {
		check(os.WriteFile(f.file(p), []byte("data"), 0600))
	}
	op := operation{Volume: f.vid, ToVolume: home.ID, Op: "copy", Paths: []string{"copy.txt"}}
	grant(List)
	f.call("POST", "files", op, 403)
	grant(Read | List)
	f.call("POST", "files", op, 200)
	op.Op = "move"
	op.Paths = []string{"move.txt"}
	for _, right := range []int{Read, Move, Write, Delete} {
		grant(All &^ right)
		f.call("POST", "files", op, 403)
	}
	grant(List | Read | Write | Move)
	f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Name: "renamed.txt", Paths: []string{"rename.txt"}}, 200)
	grant(All)
	f.cookie = admin
	f.call("PUT", "rules?volume="+f.vid, driveRules{Folders: []folderRule{{Principal: uid, Path: "move.txt", Rights: List | Read}}}, 200)
	f.cookie = member
	f.call("POST", "files", op, 403)
	f.call("POST", "rename", renameRequest{Volume: f.vid, Paths: op.Paths, Template: "new{ext}"}, 403)
	f.cookie = admin
	f.call("PUT", "rules?volume="+f.vid, driveRules{Revision: 1}, 200)
	f.cookie = member
	f.call("POST", "files", op, 200)
	grant(List | Read)
	f.call("POST", "files", operation{Volume: home.ID, ToVolume: f.vid, Paths: op.Paths, Op: "copy"}, 403)
}

func TestBatchRename(t *testing.T) {
	f := setup(t)
	for _, p := range []string{"IMG_001.txt", "IMG_002.txt", "busy.txt"} {
		check(os.WriteFile(f.file(p), []byte(p), 0600))
	}
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	findID := func(name string) string {
		for _, it := range page.Items {
			if it.Name == name {
				return it.ID
			}
		}
		t.Fatal(name)
		return ""
	}
	id := findID("IMG_001.txt")
	_, shared := f.shareLink(id, "")
	in := renameRequest{Volume: f.vid, Paths: []string{"IMG_001.txt", "IMG_002.txt"}, Template: "{name}-{n}{ext}", Start: 8, Digits: 2, Regex: true, Find: "^IMG_0(.*)$", Replace: "Scene-$1"}
	var preview struct {
		Rows            []renameRow
		Changes, Issues int
		Proof           string
	}
	checkPlan := func(issues int) {
		t.Helper()
		in.Apply = ""
		preview.Rows = nil
		check(json.Unmarshal(f.call("POST", "rename", in, 200).Body.Bytes(), &preview))
		if preview.Issues != issues || len(preview.Rows) != len(in.Paths) || preview.Proof == "" {
			t.Fatal(preview)
		}
		in.Apply = preview.Proof
	}
	checkPlan(0)
	if preview.Changes != 2 || preview.Rows[0].After != "Scene-01-08.txt" || preview.Rows[1].After != "Scene-02-09.txt" {
		t.Fatal(preview)
	}
	check(os.WriteFile(f.file("IMG_002.txt"), []byte("changed"), 0600))
	f.call("POST", "rename", in, 409)
	_, err := os.Stat(f.file("IMG_001.txt"))
	check(err)
	for _, pattern := range []string{"busy{ext}", "duplicate{ext}", "../{name}", ".lunaris-{name}", "{artist}{ext}"} {
		in.Template = pattern
		checkPlan(2)
		f.call("POST", "rename", in, 409)
	}
	in.Apply = ""
	in.Find = "(["
	f.call("POST", "rename", in, 400)
	in.Find = "IMG_"
	in.Regex = false
	in.Replace = "name-"
	in.Template = "{name}{ext}"
	checkPlan(0)
	f.call("POST", "rename", in, 200)
	if !strings.Contains(f.call("GET", "items/"+id, nil, 200).Body.String(), "name-001.txt") {
		t.Fatal("ID lost")
	}
	if got := f.call("GET", shared+"/download", nil, 200).Body.String(); got != "IMG_001.txt" {
		t.Fatal("share lost")
	}
}

func TestIndexedBatchRename(t *testing.T) {
	f := setup(t)
	check(os.WriteFile(f.file("photo.jpg"), cameraSample(false), 0600))
	f.s.refreshIndex(f.vid)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='photo.jpg' AND metadata<>''", f.vid)
	in := renameRequest{Volume: f.vid, Paths: []string{"photo.jpg"}, Template: "{taken} {camera} {width}x{height}{ext}"}
	var result struct {
		Rows  []renameRow
		Proof string
	}
	check(json.Unmarshal(f.call("POST", "rename", in, 200).Body.Bytes(), &result))
	if len(result.Rows) != 1 || result.Rows[0].After != "2026-06-15 Canon EOS R6 480x640.jpg" {
		t.Fatal(result)
	}
	in.Apply = result.Proof
	f.call("POST", "rename", in, 200)
	_, err := os.Stat(f.file(result.Rows[0].After))
	check(err)
}
