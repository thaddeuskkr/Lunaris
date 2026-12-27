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
		f.call("PUT", rules, driveRules{Browsing: &bad}, 400)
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
	f.call("PUT", personalRules, driveRules{Browsing: &BrowseDefaults{Sort: "modified", Tag: "  personal tag  "}}, 200)
	var saved driveRules
	check(json.Unmarshal(f.call("GET", personalRules, nil, 200).Body.Bytes(), &saved))
	if saved.Browsing == nil || saved.Browsing.Tag != "personal tag" {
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
	f.call("PUT", rules, driveRules{Browsing: &override}, 200)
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
