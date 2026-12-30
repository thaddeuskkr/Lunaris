package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestFolderRestrictions(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	group := f.post("admin/group", object{"name": "Staff"})
	uid := f.post("admin/user", object{"name": "editor", "password": "a valid password", "groups": []string{group}})
	f.post("admin/grant", object{"principal": uid, "id": f.vid, "rights": All})
	check(os.MkdirAll(f.file("Area/Café"), 0700))
	for _, name := range []string{"Area/Café/secret", "Area/.hidden", "Area/public"} {
		check(os.WriteFile(f.file(name), []byte("same"), 0600))
	}
	list := "files?volume=" + f.vid
	var page struct {
		Items []item
		Total int
	}
	check(json.Unmarshal(f.call("GET", list+"&path=Area/Caf%C3%A9", nil, 200).Body.Bytes(), &page))
	secret := page.Items[0].ID
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND content<>'' GROUP BY vid HAVING count(*)=3", f.vid)
	f.cookie = f.call("POST", "login", object{"name": "editor", "password": "a valid password"}, 200).Result().Cookies()[0].Value
	editor := f.cookie
	size := "size?volume=" + f.vid + "&path=Area"
	if f.call("GET", size, nil, 200).Body.String() != "12\n" {
		t.Fatal("expected all files before applying restrictions")
	}
	id := f.post("uploads", f.upload("Area/Café/book", []byte("ok")))
	f.cookie = admin
	rules := driveRules{HideHidden: true, Folders: []folderRule{{Principal: group, Path: "AREA/Cafe\u0301", Rights: 0}, {Principal: uid, Path: "Area/public", Rights: List | Read | Write | Move | Share}}}
	route := "rules?volume=" + f.vid
	f.call("PUT", route, rules, 200)
	f.call("PUT", route, rules, 409)
	var snapshot struct {
		Volumes []struct {
			ID          string
			FolderRules []folderRule
			HideHidden  bool
		}
	}
	check(json.Unmarshal(f.call("GET", "admin", nil, 200).Body.Bytes(), &snapshot))
	if len(snapshot.Volumes) != 1 || snapshot.Volumes[0].ID != f.vid || !snapshot.Volumes[0].HideHidden || len(snapshot.Volumes[0].FolderRules) != 2 || snapshot.Volumes[0].FolderRules[0] != rules.Folders[0] {
		t.Fatalf("shared drive rules missing: %+v", snapshot)
	}
	target := "rules/target?volume=" + f.vid + "&path="
	for path, want := range map[string]string{"Area": "folder", "Area/public": "file", "Area/future": "missing"} {
		var result struct{ Kind string }
		check(json.Unmarshal(f.call("GET", target+path, nil, 200).Body.Bytes(), &result))
		if result.Kind != want {
			t.Fatalf("target %s: %v", path, result)
		}
	}
	f.call("GET", target+"../outside", nil, 400)
	preview := object{"rights": List | Read | Write, "hideHidden": true, "folders": []folderRule{
		{group, "Area/Café", List | Read},
		{uid, "AREA/Cafe\u0301/Originals", List | Write},
		{uid, "Area/Caféteria", All},
		{uid, "Area/.private", All},
		{uid, "area/café/ORIGINALS", All},
	}}
	var outcome []struct {
		Rights  int
		Sources []int
	}
	check(json.Unmarshal(f.call("POST", "rules/preview", preview, 200).Body.Bytes(), &outcome))
	if len(outcome) != 4 || outcome[0].Rights != List|Read || outcome[1].Rights != List || outcome[2].Rights != List|Read|Write || outcome[3].Rights != 0 || len(outcome[1].Sources) != 3 || outcome[1].Sources[2] != 4 {
		t.Fatalf("folder permission preview: %+v", outcome)
	}
	f.call("POST", "rules/preview", object{"folders": make([]folderRule, 129)}, 400)
	f.restart()
	f.call("GET", "files/"+secret, nil, 200)
	f.cookie = editor
	if f.call("GET", size, nil, 200).Body.String() != "4\n" {
		t.Fatal("reused a folder size from before access was restricted")
	}
	f.call("GET", route, nil, 403)
	f.call("GET", target+"Area", nil, 403)
	f.call("POST", "rules/preview", preview, 403)
	for _, q := range []string{"&path=Area", "&within=area&kind=file", "&duplicates=1"} {
		check(json.Unmarshal(f.call("GET", list+q, nil, 200).Body.Bytes(), &page))
		want := 1
		if q == "&duplicates=1" {
			want = 0
		}
		if page.Total != want || len(page.Items) != want || want > 0 && page.Items[0].Name != "public" {
			t.Fatalf("%s: %+v", q, page)
		}
	}
	f.call("GET", "files/"+secret, nil, 403)
	f.call("GET", list+"&path=Area/Caf%C3%A9", nil, 403)
	f.call("PUT", "uploads/"+id+"/0", []byte("ok"), 403)
	f.call("POST", "uploads", f.upload("Area/.secret"), 403)
	f.call("POST", "files", f.op("delete", "Area"), 403)
	f.call("POST", "files", f.op("delete", "Area/public"), 403)
	f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Paths: []string{"Area"}, Name: "Elsewhere"}, 403)
	z := f.call("POST", "archive", f.op("", "Area"), 200).Body.Bytes()
	archive, e := zip.NewReader(bytes.NewReader(z), int64(len(z)))
	check(e)
	if len(archive.File) != 2 || archive.File[1].Name != "Area/public" {
		t.Fatal("archive contained restricted entries")
	}
	f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Paths: []string{"Area/public"}, Name: "elsewhere"}, 200)
	f.cookie = admin
	f.call("PUT", route, driveRules{Revision: 1, Folders: []folderRule{{Principal: group, Path: "Area/Café", Rights: List | Write | Move}}}, 200)
	f.cookie = editor
	for _, p := range []string{"Area", "Area/Café"} {
		f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Paths: []string{p}, Name: "visible"}, 403)
	}
	f.call("POST", "files", operation{Volume: f.vid, Op: "move", Paths: []string{"Area/Café/secret"}}, 403)
	f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Paths: []string{"Area/Café/secret"}, Name: "inside"}, 200)
}

func TestDriveAdmission(t *testing.T) {
	f := setup(t)
	route := "rules?volume=" + f.vid
	r := driveRules{MinSize: 2, MaxSize: 4, HourFiles: 1, Organize: "day"}
	f.call("PUT", route, r, 200)
	f.call("POST", "uploads", f.upload("empty"), 413)
	f.call("POST", "uploads", f.upload("big", []byte("12345")), 413)
	b := []byte("abc")
	m := f.upload("folder/test", b)
	id := f.post("uploads", m)
	f.call("POST", "uploads", f.upload("other", b), 429)
	f.call("PUT", "uploads/"+id+"/0", b, 200)
	f.restart()
	if f.post("uploads", m) != id {
		t.Fatal("lost reservation")
	}
	target := "folder/" + time.Now().UTC().Format("2006/01/02") + "/test"
	if !strings.Contains(f.call("POST", "uploads/"+id+"/finish", nil, 200).Body.String(), target) {
		t.Fatal("missing date routing")
	}
	data, e := os.ReadFile(f.file(target))
	check(e)
	if !bytes.Equal(data, b) {
		t.Fatal("wrong file")
	}
	f.call("PUT", route, driveRules{Revision: 1, MaxFiles: 1}, 200)
	f.call("POST", "uploads", f.upload("other", b), 413)
	f.call("POST", "files", f.op("create", "extra.txt"), 413)
	f.call("PUT", route, driveRules{Revision: 2, Free: 1<<53 - 1}, 200)
	f.call("POST", "uploads", f.upload("other", b), 507)
}
