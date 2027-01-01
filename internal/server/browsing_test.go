package server

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
)

func TestBrowsingDefaults(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	current := *f.s.settings.Load()
	if current.Browsing != (BrowseDefaults{Sort: "name"}) {
		t.Fatal("unexpected initial view", current.Browsing)
	}
	rules := "rules?volume=" + f.vid
	for _, bad := range []BrowseDefaults{
		{Sort: "random"}, {Sort: "name", Flag: "none"}, {Sort: "name", Colour: "pink"},
		{Sort: "name", Tag: strings.Repeat("x", 81)}, {Sort: "type", Extensions: "../dir"},
		{Sort: "modified", Extensions: strings.Repeat("jpg,", 50) + "png"},
	} {
		current.Browsing = bad
		f.call("PUT", "admin/settings", current, 400)
		f.call("PUT", rules, object{"Browsing": bad}, 400)
	}
	check(os.Mkdir(f.file("Album"), 0700))
	var ids []string
	for _, name := range []string{"A.JPG", "Z.jpg", "Album/Nested.jpg", "Other.png"} {
		ids = append(ids, strings.TrimPrefix(mediaFile(f, name, []byte(name)), "files/"))
	}
	mediaFile(f, "A.NEF", []byte("original"))
	mediaFile(f, "B.jpg", []byte("other"))
	f.call("PUT", "photos", object{"volume": f.vid, "ids": ids, "flag": "pick", "colour": "blue", "addTags": []string{"Summer"}}, 200)
	current.Browsing = BrowseDefaults{Sort: "name", Desc: true, HideRaw: true, Tag: "summer", Flag: "pick", Colour: "blue", Extensions: ".JPG, nef"}
	f.call("PUT", "admin/settings", current, 200)
	f.call("PUT", "admin/settings", current, 409)
	f.restart()
	if f.s.settings.Load().Browsing != current.Browsing {
		t.Fatal("lost server defaults")
	}
	list := func(query string, want string) {
		t.Helper()
		page, _, n := photoPage(f, query)
		names := []string{}
		for _, it := range page {
			names = append(names, it.Path)
		}
		if strings.Join(names, ",") != want || n != len(page) {
			t.Errorf("query %s returned %v total %d, want %s", query, names, n, want)
		}
	}
	list("", "Album,A.JPG,A.NEF,B.jpg,Other.png,Z.jpg")
	list("defaults=1", "Album,Z.jpg,A.JPG")
	list("defaults=1&photoSelect=tag&value=Summer", "Z.jpg,A.JPG")
	list("defaults=1&photoSelect=flag&value=unflagged", "")
	list("defaults=1&desc=0&hideRaw=0", "Album,A.JPG,A.NEF,Z.jpg")
	list("defaults=1&path=Album", "Album/Nested.jpg")
	list("defaults=1&dirs=1", "Album")
	list("defaults=1&flag=unflagged", "B.jpg")
	list("defaults=1&q=Nested", "Album/Nested.jpg")
	// An old settings client leaves the new fields out.
	var legacy object
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &legacy))
	snapshot := legacy["settings"].(map[string]any)
	delete(snapshot, "Browsing")
	f.call("PUT", "admin/settings", snapshot, 200)
	list("defaults=1", "Album,Z.jpg,A.JPG")
	f.cookie = ""
	if strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "summer") {
		t.Fatal("public profile exposed a filter")
	}
	f.cookie = admin
	id := f.post("admin/user", object{"name": "tester", "password": "test account password"})
	grant := func(mask int) {
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": id, "rights": mask}, 200)
	}
	grant(List | Read)
	member := f.call("POST", "login", object{"name": "tester", "password": "test account password"}, 200).Result().Cookies()[0].Value
	f.cookie = member
	f.call("PUT", "admin/settings", *f.s.settings.Load(), 403)
	f.call("PUT", rules, driveRules{}, 403)
	personalRules := "rules?volume=" + f.home()
	f.call("PUT", personalRules, object{"Browsing": BrowseDefaults{Sort: "modified", Tag: "  personal tag  "}}, 200)
	var saved driveRules
	check(json.Unmarshal(f.call("GET", personalRules, nil, 200).Body.Bytes(), &saved))
	if saved.Browsing == nil || saved.Browsing.Tag == nil || *saved.Browsing.Tag != "personal tag" {
		t.Fatal("lost private drive settings")
	}
	list("defaults=1", "Album") // Admin's private markings remain private.
	f.cookie = admin
	if strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "personal tag") {
		t.Fatal("private drive defaults exposed to another account")
	}
	grant(List)
	f.cookie = member
	list("defaults=1", "Album,Z.jpg,B.jpg,A.NEF,A.JPG")
	f.cookie = admin
	override := BrowseDefaults{Sort: "type", Extensions: "png"}
	f.call("PUT", rules, object{"Browsing": override}, 200)
	f.call("PUT", rules, driveRules{}, 409)
	f.restart()
	var me struct {
		Browsing BrowseDefaults
		Volumes  []volume
	}
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
	if me.Browsing != current.Browsing || len(me.Volumes) < 2 {
		t.Fatal("missing defaults or drives")
	}
	for _, v := range me.Volumes {
		if v.ID == f.vid && (v.Browsing == nil || *v.Browsing != override) || v.Personal && v.Browsing != nil {
			t.Fatal("incorrect drive override")
		}
	}
	list("defaults=1", "Album,Other.png")
	f.call("PUT", rules, driveRules{Revision: 1}, 200)
	list("defaults=1", "Album,Z.jpg,A.JPG")
}

func TestBrowsingDefaultsPaging(t *testing.T) {
	f := setup(t)
	for i := 0; i < 211; i++ {
		for _, ext := range []string{".jpg", ".txt"} {
			check(os.WriteFile(f.file(fmt.Sprintf("%03d%s", i, ext)), nil, 0600))
		}
	}
	settings := *f.s.settings.Load()
	settings.Browsing = BrowseDefaults{Sort: "name", Desc: true, Extensions: "jpg"}
	f.call("PUT", "admin/settings", settings, 200)
	page, cursor, n := photoPage(f, "defaults=1")
	if n != 211 || len(page) != 200 || cursor == "" || page[0].Name != "210.jpg" || page[199].Name != "011.jpg" {
		t.Fatal("incorrect first page", n, len(page))
	}
	page, cursor, n = photoPage(f, "defaults=1&cursor="+url.QueryEscape(cursor))
	if n != 211 || len(page) != 11 || cursor != "" || page[0].Name != "010.jpg" || page[10].Name != "000.jpg" {
		t.Fatal("incorrect last page", n, len(page))
	}
}

func TestAccountBrowsing(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	uid, reader := f.testReader("reader")
	const endpoint = "preferences/browsing"
	f.call("PUT", "admin/private-rules", object{"Browsing": BrowseDefaults{Sort: "name", Desc: true, HideRaw: true, Extensions: "txt"}}, 200)
	f.cookie = ""
	f.call("PUT", endpoint, object{}, 401)
	f.cookie = reader
	for _, bad := range []object{
		{"Sort": "none"}, {"Columns": 8}, {"Density": 74}, {"Density": 201},
		{"Filters": object{"Extensions": "../dir"}}, {"Filters": object{"Flag": "wrong"}},
		{"ShowHidden": "yes"}, {"uid": "another"},
	} {
		f.call("PUT", endpoint, bad, 400)
	}
	home := f.home()
	v := f.s.openHome(uid)
	defer v.Root.Close()
	for _, name := range []string{"Z.jpg", "Z.NEF", ".hidden.jpg", "A.jpg", "B.txt"} {
		check(v.Root.WriteFile(name, nil, 0600))
	}
	f.call("PUT", endpoint, object{"ShowDescriptions": false, "ShowHidden": false, "Grid": true, "Columns": 0, "Density": 125, "Filters": object{"Extensions": "  jpg, nef  "}}, 200)
	f.restart()
	var me struct{ Preferences preferences }
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
	p := me.Preferences.Browsing
	if p.Grid == nil || !*p.Grid || p.Density == nil || *p.Density != 125 || p.Columns == nil || *p.Columns != 0 ||
		p.ShowDescriptions == nil || *p.ShowDescriptions || p.ShowHidden == nil || *p.ShowHidden ||
		p.Filters == nil || p.Filters.Extensions != "jpg, nef" || p.HideRaw != nil {
		t.Fatal("lost or unnormalized account defaults", p)
	}
	list := func(q, want string) {
		t.Helper()
		var page struct{ Items []item }
		check(json.Unmarshal(f.call("GET", "files?volume="+home+"&"+q, nil, 200).Body.Bytes(), &page))
		var names []string
		for _, it := range page.Items {
			names = append(names, it.Name)
		}
		if strings.Join(names, ",") != want {
			t.Fatalf("got %v for %s, want %s", names, q, want)
		}
	}
	list("defaults=1", "Z.jpg,A.jpg")
	// Private choices override only the fields set by the owner. The
	// account's extension filter and the server's direction still apply.
	f.call("PUT", "rules?volume="+home, object{"Browsing": object{"HideRaw": false, "ShowHidden": true}}, 200)
	list("defaults=1", "Z.NEF,Z.jpg,A.jpg,.hidden.jpg")
	list("defaults=1&hidden=0&hideRaw=1", "Z.jpg,A.jpg")
	f.call("PUT", "rules?volume="+home, object{"Revision": 1, "Browsing": nil}, 200)
	list("defaults=1&hidden=1&hideRaw=0&desc=0", ".hidden.jpg,A.jpg,Z.jpg,Z.NEF")
	list("defaults=1&q=B.txt", "B.txt")
	list("", ".hidden.jpg,A.jpg,B.txt,Z.jpg,Z.NEF")
	f.cookie = admin
	if strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "jpg, nef") {
		t.Fatal("preferences leaked")
	}
	f.cookie = reader
	f.call("PUT", endpoint, object{"HideRaw": false, "Desc": false, "Filters": object{}}, 200)
	list("defaults=1", ".hidden.jpg,A.jpg,B.txt,Z.jpg,Z.NEF")
	f.call("PUT", endpoint, object{}, 200)
	list("defaults=1", "B.txt")
}

func TestSharedFolderBrowsing(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	sender, owner := f.testReader("sender")
	recipient, reader := f.testReader("recipient")
	f.post("admin/grant", object{"id": f.vid, "principal": sender, "rights": List | Read | Share})
	check(os.MkdirAll(f.file("PrivateParent/Nested"), 0700))
	for name, data := range map[string][]byte{
		"README.md": []byte("outside"), "PrivateParent/README.md": []byte("inside"), "PrivateParent/.dot": []byte("hidden"),
		"PrivateParent/Nested/README.md": []byte("restricted"), "PrivateParent/Nested/description.txt": []byte("fallback"),
		"PrivateParent/Nested/A.jpg": nil, "PrivateParent/Nested/Z.jpg": taggedPhoto(), "PrivateParent/Nested/Z.NEF": nil,
		"PrivateParent/Nested/Lone.NEF": nil, "PrivateParent/Nested/.dot.jpg": nil,
	} {
		check(os.WriteFile(f.file(name), data, 0600))
	}
	settings := *f.s.settings.Load()
	settings.Browsing = BrowseDefaults{Sort: "name", HideRaw: true, Extensions: "jpg,nef"}
	f.call("PUT", "admin/settings", settings, 200)
	f.cookie = owner
	f.call("PUT", "preferences/browsing", object{"Filters": object{"Tag": "sender-only"}}, 200)
	share := "direct-shares/" + f.shareItem(f.vid, recipient, directView)
	base := share + "/browser/"
	f.cookie = reader
	list := func(query, want string) []item {
		t.Helper()
		var page struct {
			Items []item
			Total int
		}
		data := f.call("GET", base+"list?"+query, nil, 200).Body.Bytes()
		if strings.Contains(string(data), "PrivateParent") || strings.Contains(string(data), f.vid) {
			t.Fatal(string(data))
		}
		check(json.Unmarshal(data, &page))
		var names []string
		for _, it := range page.Items {
			if it.ID != "" {
				t.Fatal("shared ID", it.ID)
			}
			names = append(names, it.Name)
		}
		if strings.Join(names, ",") != want || page.Total != len(page.Items) {
			t.Fatalf("%s: %v, total %d, want %s", query, names, page.Total, want)
		}
		return page.Items
	}
	list("defaults=1", "Nested")
	list("hidden=0", "Nested,README.md")
	list("defaults=1&q=README", "README.md,README.md")
	nested := "path=Nested&defaults=1&hidden=0"
	items := list(nested, "A.jpg,Lone.NEF,Z.jpg")
	if pair := items[2].Photo.Pair; pair == nil || pair.Path != "Nested/Z.NEF" || pair.ID != "" || pair.Rights != directView {
		t.Fatalf("wrong pair %+v", pair)
	}
	list(nested+"&hideRaw=0", "A.jpg,Lone.NEF,Z.jpg,Z.NEF")
	desc := func(query, want string) {
		t.Helper()
		data := f.call("GET", base+"description"+query, nil, 200).Body.String()
		if !strings.Contains(data, want) || strings.Contains(data, "PrivateParent") || strings.Contains(data, f.vid) {
			t.Fatal(data)
		}
	}
	desc("", "inside")
	f.call("GET", base+"description?path=..", nil, 400)
	f.call("PUT", base+"markings", object{"paths": []string{"Nested/Z.jpg"}, "addTags": []string{"Mine"}}, 200)
	f.cookie = admin
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='PrivateParent/Nested/Z.jpg' AND metadata<>''", f.vid)
	rules := object{"HideHidden": true, "Browsing": BrowseDefaults{Sort: "captured", HideRaw: true, Tag: "Mine"}, "Folders": []folderRule{{Principal: sender, Path: "PrivateParent/Nested/README.md", Rights: List | Read}}}
	f.call("PUT", "rules?volume="+f.vid, rules, 200)
	f.cookie = reader
	meta := f.call("GET", share, nil, 200).Body.String()
	if !strings.Contains(meta, `"hiddenLocked":true`) || !strings.Contains(meta, `"filtered":true`) || strings.Contains(meta, "Mine") || strings.Contains(meta, "sender-only") {
		t.Fatal(meta)
	}
	desc("?path=Nested", "fallback")
	items = list(nested, "Z.jpg")
	if items[0].Captured == "" || items[0].Photo.Pair == nil || items[0].Photo.Pair.Path != "Nested/Z.NEF" {
		t.Fatalf("missing indexed metadata %v", items)
	}
	list("path=Nested&hidden=1", "A.jpg,description.txt,Lone.NEF,Z.jpg,Z.NEF")
	f.call("PUT", "preferences/browsing", object{"Filters": object{"Extensions": "jpg"}, "ShowHidden": true}, 200)
	list("path=Nested&defaults=1", "Z.jpg,A.jpg")
	f.cookie = owner
	f.call("DELETE", share, nil, 200)
	f.cookie = reader
	f.call("GET", base+"description", nil, 404)
	f.call("GET", base+"list?defaults=1", nil, 404)
}

func TestSharedBrowsingPaging(t *testing.T) {
	f := setup(t)
	reader, cookie := f.testReader("reader")
	check(os.Mkdir(f.file("Shoot"), 0700))
	for i := range pageSize + 3 {
		for _, ext := range []string{".jpg", ".nef"} {
			check(os.WriteFile(f.file(fmt.Sprintf("Shoot/%03d%s", i, ext)), nil, 0600))
		}
	}
	check(os.Mkdir(f.file("Shoot/.hidden"), 0700))
	check(os.WriteFile(f.file("Shoot/.hidden/README.md"), []byte("hidden"), 0600))
	share := "direct-shares/" + f.shareItem(f.vid, reader, directView)
	f.call("PUT", "rules?volume="+f.vid, driveRules{HideHidden: true}, 200)
	route := share + "/browser/list?defaults=1&hidden=1&cursor="
	f.cookie = cookie
	f.call("GET", share+"/browser/description?path=.hidden", nil, 403)
	f.call("GET", share+"/browser/list?hidden=1&path=.hidden", nil, 403)
	f.call("GET", share+"/download?path=.hidden/README.md", nil, 403)
	f.call("PUT", "preferences/browsing", object{"HideRaw": true, "Desc": true}, 200)
	cursor := ""
	for i := range 2 {
		var page struct {
			Items  []item
			Cursor string
			Total  int
		}
		check(json.Unmarshal(f.call("GET", route+url.QueryEscape(cursor), nil, 200).Body.Bytes(), &page))
		if page.Total != pageSize+3 || i == 0 && (len(page.Items) != pageSize || page.Cursor == "") || i == 1 && (len(page.Items) != 3 || page.Cursor != "") {
			t.Fatal("bad page", i, page.Total, len(page.Items))
		}
		for j, it := range page.Items {
			if it.Path != fmt.Sprintf("%03d.jpg", pageSize+2-i*pageSize-j) {
				t.Fatal("bad order", it.Path)
			}
		}
		cursor = page.Cursor
	}
}
