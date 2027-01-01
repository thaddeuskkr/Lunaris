package server

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPrivateDefaults(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	home := f.home()
	ownerRules := "rules?volume=" + home
	const endpoint = "admin/private-rules"
	get := func(path string) rulesDraft {
		t.Helper()
		var d rulesDraft
		check(json.Unmarshal(f.call("GET", path, nil, 200).Body.Bytes(), &d))
		return d
	}
	// An existing complete private configuration remains explicit after upgrade.
	_, legacy := f.testReader("legacy")
	f.cookie = legacy
	legacyRules := "rules?volume=" + f.home()
	f.call("PUT", legacyRules, driveRules{Retention: 7}, 200)
	f.call("PUT", endpoint, driveRules{}, 403)
	f.call("GET", endpoint, nil, 403)
	f.call("GET", ownerRules, nil, 403)
	f.cookie = admin
	before := get(ownerRules)
	for _, invalid := range []driveRules{
		{Live: true}, {HideHidden: true}, {SharePhotoTags: true}, {SharePhotoFlags: true},
		{Folders: []folderRule{{Path: "folder"}}}, {Inherit: &privateInheritance{}},
		{Retention: 3651}, {MinSize: 20, MaxSize: 10}, {Deduplication: "bad"},
		{Browsing: &browseOverrides{Sort: new("name"), displayDefaults: displayDefaults{Columns: new(8)}}},
	} {
		f.call("PUT", endpoint, invalid, 400)
	}
	d := driveRules{Retention: 30, MinSize: 5, MaxSize: 10, Deduplication: "disabled", Organize: "day",
		Browsing: &browseOverrides{Sort: new("type"), Extensions: new(" jpg ")}}
	f.call("PUT", endpoint, d, 200)
	f.call("PUT", endpoint, d, 409)
	f.call("PUT", ownerRules, before, 409)
	f.restart()
	priv := get(ownerRules)
	if priv.Defaults == nil || priv.Defaults.Revision != 1 || priv.Defaults.Browsing.Extensions == nil || *priv.Defaults.Browsing.Extensions != "jpg" ||
		priv.Inherit == nil || !priv.Inherit.Limits || priv.MinSize != 5 || priv.MaxSize != 10 ||
		priv.Organize != "day" || priv.Retention != 30 || priv.Deduplication != "disabled" || priv.Browsing != nil {
		t.Fatalf("lost inherited drive settings: %+v", priv)
	}
	shared := "rules?volume=" + f.vid
	if v := get(shared); v.Defaults != nil || v.Inherit != nil || v.Retention != 0 || v.Deduplication != "automatic" || v.Browsing != nil || v.MinSize != 0 {
		t.Fatalf("private settings applied to shared storage %+v", v)
	}
	f.call("PUT", shared, driveRules{Inherit: priv.Inherit}, 400)
	f.call("PUT", shared, driveRules{Retention: 90, Browsing: &browseOverrides{Sort: new("size")}}, 200)
	m := f.upload("tiny", []byte("x"))
	m.Volume = home
	f.call("POST", "uploads", m, 413)
	priv.Inherit.Retention, priv.Retention = false, 0
	priv.Inherit.Limits, priv.MinSize, priv.MaxSize = false, 0, 0
	f.call("PUT", ownerRules, priv, 200)
	f.call("PUT", ownerRules, priv, 409)
	d.Revision, d.Retention, d.Organize, d.Deduplication = 1, 365, "month", "automatic"
	f.call("PUT", endpoint, d, 200)
	if v := get(ownerRules); v.Retention != 0 || v.MinSize != 0 || v.Organize != "month" || v.Deduplication != "automatic" {
		t.Fatalf("explicit off or inheritance lost %+v", v)
	}
	f.call("POST", "uploads", m, 200)
	if v := get(shared); v.Retention != 90 || v.Browsing.Sort == nil || *v.Browsing.Sort != "size" {
		t.Fatal("private change overwrote shared rules")
	}
	_, fresh := f.testReader("fresh")
	f.cookie = fresh
	if v := get("rules?volume=" + f.home()); v.Retention != 365 || v.Organize != "month" {
		t.Fatal("new private drive missing defaults")
	}
	f.cookie = legacy
	if v := get(legacyRules); v.Retention != 7 || v.MinSize != 0 || v.Organize != "" {
		t.Fatal("changed old explicit settings")
	}
}

func TestPrivateBrowsingPrecedence(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	sender, owner := f.testReader("sender")
	recipient, reader := f.testReader("reader")
	server := object{"Browsing": BrowseDefaults{Sort: "name", Desc: true, Extensions: "jpg", displayDefaults: displayDefaults{
		ShowHidden: new(false), ShowDescriptions: new(false), Grid: new(true), Columns: new(0), Density: new(150),
	}}}
	f.call("PUT", "admin/private-rules", server, 200)
	f.cookie = owner
	home := f.home()
	v := f.s.openHome(sender)
	check(v.Root.Mkdir("Album", 0700))
	for _, name := range []string{"A.jpg", "Z.jpg", ".hidden.jpg", "B.txt", "Y.txt", "Other.png"} {
		check(v.Root.WriteFile("Album/"+name, nil, 0600))
	}
	check(v.Root.Close())
	share := "direct-shares/" + f.shareItem(home, recipient, directView)
	list := func(path, want string) {
		t.Helper()
		var page struct{ Items []item }
		check(json.Unmarshal(f.call("GET", path, nil, 200).Body.Bytes(), &page))
		var names []string
		for _, entry := range page.Items {
			names = append(names, entry.Name)
		}
		if strings.Join(names, ",") != want {
			t.Fatalf("%s: got %v, want %s", path, names, want)
		}
	}
	own := "files?volume=" + home + "&path=Album&defaults=1"
	direct := share + "/browser/list?defaults=1"
	list(own, "Z.jpg,A.jpg")
	f.call("PUT", "preferences/browsing", object{"Filters": object{"Extensions": "png"}}, 200)
	list(own, "Other.png")
	f.cookie = reader
	list(direct, "Z.jpg,A.jpg")
	meta := f.call("GET", share, nil, 200).Body.String()
	for _, key := range []string{`"ShowDescriptions":false`, `"Grid":true`, `"Columns":0`, `"Density":150`, `"filtered":true`} {
		if !strings.Contains(meta, key) {
			t.Fatal(meta)
		}
	}
	if strings.Contains(meta, "jpg") || strings.Contains(meta, "png") {
		t.Fatal(meta)
	}
	f.cookie = owner
	rules := "rules?volume=" + home
	f.call("PUT", rules, object{"Browsing": object{"Sort": "name", "Desc": false, "Extensions": "txt"}}, 200)
	list(own, "B.txt,Y.txt")
	var profile struct{ Volumes []volume }
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &profile))
	var explicit *browseOverrides
	for _, v := range profile.Volumes {
		if v.ID == home {
			explicit = v.OwnerBrowsing
		}
	}
	if explicit == nil || explicit.Desc == nil || *explicit.Desc || explicit.Extensions == nil || *explicit.Extensions != "txt" || explicit.Grid != nil || explicit.ShowHidden != nil {
		t.Fatalf("profile must distinguish owner overrides from inherited fields: %+v", explicit)
	}
	f.cookie = reader
	if meta := f.call("GET", share, nil, 200).Body.String(); strings.Contains(meta, "OwnerBrowsing") || strings.Contains(meta, "txt") || strings.Contains(meta, "png") {
		t.Fatal(meta)
	}
	list(direct, "B.txt,Y.txt")
	f.call("PUT", "preferences/browsing", object{"Extensions": "", "Desc": true}, 200)
	list(direct, "Z.jpg,Y.txt,Other.png,B.txt,A.jpg")
	if meta := f.call("GET", share, nil, 200).Body.String(); !strings.Contains(meta, `"filtered":false`) || strings.Contains(meta, "txt") {
		t.Fatal(meta)
	}
	f.call("PUT", "preferences/browsing", object{"Filters": object{}, "Extensions": "txt"}, 400)
	f.call("PUT", "preferences/browsing", object{"Desc": true, "ShowHidden": true, "Filters": object{"Extensions": "jpg"}}, 200)
	list(direct, "Z.jpg,A.jpg,.hidden.jpg")
	f.call("PUT", "preferences/browsing", object{}, 200)
	list(direct, "B.txt,Y.txt")
	f.cookie = owner
	f.call("PUT", rules, object{"Revision": 1, "Browsing": object{"Desc": false}}, 200)
	list(own, "Other.png")
	f.cookie = reader
	list(direct, "A.jpg,Z.jpg")
	f.cookie = owner
	f.call("PUT", "preferences/browsing", object{}, 200)
	list(own, "A.jpg,Z.jpg")
	f.call("PUT", rules, driveRules{Revision: 2}, 200)
	list(own, "Z.jpg,A.jpg")
	f.cookie = admin
	f.call("PUT", "admin/private-rules", driveRules{Revision: 1}, 200)
	f.cookie = reader
	list(direct, ".hidden.jpg,A.jpg,B.txt,Other.png,Y.txt,Z.jpg")
}

func TestSparseBrowsingOverrides(t *testing.T) {
	f := setup(t)
	home := f.home()
	private := "rules?volume=" + home
	shared := "rules?volume=" + f.vid
	const base = "admin/private-rules"
	drive := func(id string) BrowseDefaults {
		t.Helper()
		var me struct{ Volumes []volume }
		check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
		for _, v := range me.Volumes {
			if v.ID == id && v.Browsing != nil {
				return *v.Browsing
			}
		}
		t.Fatalf("missing browsing defaults for %s", id)
		return BrowseDefaults{}
	}
	for _, bad := range []object{{"Sort": "invalid"}, {"Density": 74}, {"Extensions": "../"}, {"Unknown": true}} {
		f.call("PUT", private, object{"Browsing": bad}, 400)
	}
	f.call("PUT", base, object{"Browsing": object{"HideRaw": true, "Tag": "server", "Extensions": "jpg"}}, 200)
	f.call("PUT", private, object{"Browsing": object{"Sort": "modified"}}, 200)
	f.call("PUT", shared, object{"Browsing": object{"Desc": false}}, 200)
	if d := drive(home); d.Sort != "modified" || d.Desc || !d.HideRaw || d.Tag != "server" || d.Extensions != "jpg" {
		t.Fatalf("initial private defaults: %+v", d)
	}
	// A sort field alone must not lock direction, visibility or filters.
	c := *f.s.settings.Load()
	c.Browsing = BrowseDefaults{Sort: "size", Desc: true, HideRaw: true, Colour: "green", Extensions: "nef"}
	f.call("PUT", "admin/settings", c, 200)
	f.call("PUT", base, object{"Revision": 1, "Browsing": object{"HideRaw": false, "Tag": "new", "Grid": true, "Density": 123}}, 200)
	f.restart()
	var saved struct{ Browsing object }
	check(json.Unmarshal(f.call("GET", private, nil, 200).Body.Bytes(), &saved))
	if len(saved.Browsing) != 1 || saved.Browsing["Sort"] != "modified" {
		t.Fatalf("saved inherited settings: %v", saved)
	}
	if d := drive(home); d.Sort != "modified" || !d.Desc || d.HideRaw || d.Tag != "new" || d.Extensions != "nef" || d.Colour != "green" || d.Grid == nil || !*d.Grid || d.Density == nil || *d.Density != 123 {
		t.Fatalf("stale defaults after restart: %+v", d)
	}
	if d := drive(f.vid); d.Sort != "size" || d.Desc || !d.HideRaw || d.Tag != "" || d.Extensions != "nef" || d.Grid != nil {
		t.Fatalf("shared volume received private defaults: %+v", d)
	}
	f.call("PUT", private, object{"Revision": 1, "Browsing": object{"Desc": false, "Tag": "  ", "Columns": 0, "Grid": false}}, 200)
	if d := drive(home); d.Sort != "size" || d.Desc || d.Tag != "" || d.Colour != "green" || d.Extensions != "nef" || d.Columns == nil || *d.Columns != 0 || d.Grid == nil || *d.Grid {
		t.Fatalf("explicit clears or sort reset lost: %+v", d)
	}
	f.call("PUT", private, object{"Revision": 2, "Browsing": nil}, 200)
	if d := drive(home); d.Sort != "size" || !d.Desc || d.Tag != "new" || d.Grid == nil || !*d.Grid {
		t.Fatalf("failed to restore defaults: %+v", d)
	}
}
