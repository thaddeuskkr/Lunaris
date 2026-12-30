package server

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func waitForIndex(f *fixture, query string, args ...any) {
	f.Helper()
	end := time.Now().Add(15 * time.Second)
	for {
		if len(f.s.rows(query, args...)) > 0 {
			return
		}
		if time.Now().After(end) {
			f.Fatalf("index timeout %s: %v", query, f.s.rows("SELECT * FROM index_status"))
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestBackgroundIndex(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Library"), 0700))
	check(os.WriteFile(f.file("Library/IMG_001.JPG"), []byte("example"), 0600))
	check(os.WriteFile(f.file("a.jpg"), []byte("example"), 0600))
	check(os.WriteFile(f.file(".lunaris-test"), []byte("hidden"), 0600))
	check(os.Symlink("Library", f.file("alias")))
	for i := range 221 {
		check(os.WriteFile(f.file(fmt.Sprintf("file-%03d.txt", i)), nil, 0600))
	}
	f.call("POST", "index", object{"volume": f.vid, "verify": true}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND content<>'' GROUP BY vid HAVING count(*)=223", f.vid)
	get := func(q string) ([]item, string, int) {
		var page struct {
			Items  []item
			Cursor string
			Total  int
		}
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&"+q, nil, 200).Body.Bytes(), &page))
		return page.Items, page.Cursor, page.Total
	}
	rows, _, n := get("within=LIBRARY&ext=.jpg,png&min=7&max=7&exclude=png&kind=file&versions=1")
	if n != 1 || rows[0].Name != "IMG_001.JPG" || rows[0].Version == "" {
		t.Fatal(rows)
	}
	id := rows[0].ID
	if _, _, n = get("kind=folder"); n != 1 {
		t.Fatal("directory leak", n)
	}
	key := digest("7:2097152:" + digest("example"))
	if rows, _, n = get("match=" + key); n != 2 {
		t.Fatal("bad match", rows)
	}
	if rows, _, n = get("duplicates=1&ext=jpg"); n != 2 || rows[0].Duplicate != key {
		t.Fatal("duplicate results", rows)
	}
	for _, order := range []string{"name", "type", "size", "modified"} {
		for _, desc := range []string{"0", "1"} {
			q := "ext=txt&sort=" + order + "&desc=" + desc
			rows, cur, n := get(q)
			if cur == "" || n != 221 || len(rows) != 200 {
				t.Fatal("first page", n)
			}
			more, cur, n := get(q + "&cursor=" + url.QueryEscape(cur))
			if cur != "" || n != 221 || len(more) != 21 || more[0].ID == rows[199].ID {
				t.Fatal("next page", len(more), n, order)
			}
		}
	}
	f.call("GET", "files?volume="+f.vid+"&match=abc", nil, 400)
	f.call("GET", "files?volume="+f.vid+"&ext=txt&cursor=bad", nil, 400)
	f.restart()
	if rows, _, n = get("match=" + key + "&path=Library"); n != 1 || rows[0].ID != id {
		t.Fatal("index did not persist", rows)
	}
	// Simulate corruption that preserves the file's identity and timestamp.
	st, e := os.Stat(f.file("a.jpg"))
	check(e)
	check(os.WriteFile(f.file("a.jpg"), []byte("changed"), 0600))
	check(os.Chtimes(f.file("a.jpg"), st.ModTime(), st.ModTime()))
	f.call("POST", "index", object{"volume": f.vid, "check": true}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='a.jpg' AND suspect=1", f.vid)
	if rows, _, n = get("integrity=1"); n != 1 || rows[0].Name != "a.jpg" {
		t.Fatal("missing suspect", rows)
	}
	check(os.Rename(f.file("Library"), f.file("Renamed")))
	check(os.Symlink("Renamed", f.file("Library")))
	if rows, _, n = get("match=" + key); n != 0 {
		t.Fatal("stale results through link", rows)
	}
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='Renamed/IMG_001.JPG' AND content=?", f.vid, key)
	if rows, _, n = get("match=" + key); n != 1 || rows[0].Path != "Renamed/IMG_001.JPG" {
		t.Fatal("external move", rows)
	}
}

func TestIndexVisibility(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	var home string
	check(f.s.db.QueryRow("SELECT vid FROM homes").Scan(&home))
	f.call("POST", "files", operation{Op: "create", Volume: home, Paths: []string{"personal.txt"}}, 200)
	uid := f.post("admin/user", object{"name": "user", "password": "unrelated user secret"})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List}, 200)
	f.cookie = f.call("POST", "login", object{"name": "user", "password": "unrelated user secret"}, 200).Result().Cookies()[0].Value
	waitForIndex(f, "SELECT 1 FROM file_index WHERE path='personal.txt' AND vid=?", home)
	if len(f.s.rows("SELECT 1 FROM file_index WHERE path LIKE '%personal.txt' AND vid=?", f.vid)) != 0 {
		t.Fatal("home indexed in shared root")
	}
	f.call("GET", "index?volume="+home, nil, 403)
	f.call("GET", "files?volume="+home+"&ext=txt", nil, 403)
	f.call("GET", "index?volume="+f.vid, nil, 200)
	for _, q := range []string{"duplicates=1", "versions=1", "tags=private", "taken=2020-01-01", "match=" + strings.Repeat("0", 64)} {
		f.call("GET", "files?volume="+f.vid+"&"+q, nil, 403)
	}
	f.call("POST", "index", object{"volume": f.vid}, 403)
	f.cookie = admin
	check(os.WriteFile(f.file("old.file"), []byte("x"), 0600))
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='old.file'", f.vid)
	f.call("POST", "admin/volume", object{"id": f.vid, "name": "New", "root": t.TempDir(), "confirm": true}, 200)
	if len(f.s.rows("SELECT * FROM file_index WHERE vid=?", f.vid)) > 0 {
		t.Fatal("detached index survived")
	}
	f.call("GET", "index?volume="+f.vid, nil, 403)
}

func TestIndexedFolderSizesRespectList(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	group := f.post("admin/group", object{"name": "Team"})
	uid := f.post("admin/user", object{"name": "member", "password": "a valid password", "groups": []string{group}})
	f.post("admin/grant", object{"principal": uid, "id": f.vid, "rights": List | Read})
	for _, folder := range []string{"Art/.archive", "Art/Café/Private", "Art/Café2"} {
		check(os.MkdirAll(f.file(folder), 0700))
	}
	for i, name := range []string{"Art/open", "Art/Café2/a", "Art/note", "Art/.dot", "Art/.archive/b", "Art/Café/a", "Art/Café/Private/b"} {
		check(os.WriteFile(f.file(name), make([]byte, 1<<i), 0600))
	}
	route := "rules?volume=" + f.vid
	rules := driveRules{HideHidden: true, Folders: []folderRule{
		{Principal: group, Path: "ART/Cafe\u0301", Rights: 0},
		{Principal: uid, Path: "Art/Café/Private", Rights: 0},
		{Principal: uid, Path: "Art/note", Rights: 0},
		{Principal: uid, Path: "Art/Café2", Rights: List},
	}}
	f.call("PUT", route, rules, 200)
	f.s.indexPass(t.Context(), map[string]bool{f.vid: true})
	list := func(query string) item {
		t.Helper()
		var page struct{ Items []item }
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+query, nil, 200).Body.Bytes(), &page))
		if len(page.Items) != 1 || page.Items[0].Name != "Art" {
			t.Fatal(page)
		}
		return page.Items[0]
	}
	assertSize := func(it item, want int64) {
		t.Helper()
		if it.FolderSize == nil || *it.FolderSize != want {
			t.Fatalf("wrong size for %q, expected %d: %s", it.Path, want, jsonText(it))
		}
	}
	assertSize(list("&hidden=0"), 127)
	f.cookie = f.call("POST", "login", object{"name": "member", "password": "a valid password"}, 200).Result().Cookies()[0].Value
	member := f.cookie
	art := list("")
	assertSize(art, 3)
	assertSize(list("&q=art&kind=folder"), 3)
	f.call("PUT", "favourites", object{"ids": []string{art.ID}}, 200)
	var saved []struct{ Item item }
	check(json.Unmarshal(f.call("GET", "favourites", nil, 200).Body.Bytes(), &saved))
	if len(saved) != 1 {
		t.Fatal(saved)
	}
	assertSize(saved[0].Item, 3)
	var sizes sizeSummary
	check(json.Unmarshal(f.call("GET", "size?volume="+f.vid+"&path=Art&details", nil, 200).Body.Bytes(), &sizes))
	if sizes.Bytes != 3 || sizes.Files != 2 || sizes.Folders != 1 || f.s.exists("SELECT 1 FROM folder_sizes") {
		t.Fatalf("Details should reuse only listable entries: %+v", sizes)
	}
	f.call("GET", "size?volume="+f.vid+"&path=Art/Caf%C3%A9", nil, 403)
	// Membership changes take effect immediately, even before another scan.
	f.cookie = admin
	f.post("admin/user", object{"id": uid, "name": "member", "groups": []string{}})
	f.cookie = member
	assertSize(list(""), 35)
	// A new restriction must never expose a total from an unsplit index.
	f.cookie = admin
	rules.Revision = 1
	rules.Folders = append(rules.Folders, folderRule{Principal: uid, Path: "Art/open"})
	f.call("PUT", route, rules, 200)
	f.cookie = member
	if it := list(""); it.FolderSize != nil {
		assertSize(it, 34)
	}
	f.s.indexPass(t.Context(), map[string]bool{f.vid: true})
	assertSize(list(""), 34)
	f.cookie = admin
	assertSize(list(""), 127)

	// The same folders must sort differently for the two viewers.
	check(os.Mkdir(f.file("Artist"), 0700))
	check(os.WriteFile(f.file("Artist/data"), make([]byte, 50), 0600))
	f.s.indexPass(t.Context(), map[string]bool{f.vid: true})
	for _, q := range []string{"&hidden=0", "&kind=folder&q=art"} {
		for cookie, first := range map[string]string{admin: "Artist", member: "Art"} {
			f.cookie = cookie
			var page struct{ Items []item }
			check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&sort=size"+q, nil, 200).Body.Bytes(), &page))
			if len(page.Items) != 2 || page.Items[0].Name != first {
				t.Fatalf("expected %s first for %q: %s", first, q, jsonText(page.Items))
			}
		}
	}
}

func TestFolderSizeSort(t *testing.T) {
	f := setup(t)
	// Equal zero-byte folders straddle a page boundary in both directions.
	var known []string
	for i := range pageSize + 1 {
		known = append(known, fmt.Sprintf("top-empty-%03d", i))
	}
	known = append(known, "top-small", "top-big")
	const pending = "top-absent"
	for _, name := range append(slices.Clone(known), pending) {
		check(os.Mkdir(f.file(name), 0700))
	}
	for name, size := range map[string]int{"top-small/data": 1, "top-big/data": 20, "top-z": 0, "top-a": 2} {
		check(os.WriteFile(f.file(name), make([]byte, size), 0600))
	}
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM indexed_sizes WHERE vid=? AND path=?", f.vid, pending)
	f.s.invalidateFolderSizes(f.vid, pending)
	files := []string{"top-z", "top-a"}
	for desc := range 2 {
		want := append(slices.Clone(known), pending)
		want = append(want, files...)
		for _, query := range []string{"", "&q=top-&exclude=skip", "&q=top-&exclude=skip&hideRaw=1"} {
			base := fmt.Sprintf("files?volume=%s&sort=size&desc=%d%s", f.vid, desc, query)
			var got []string
			var cursor string
			for {
				var page struct {
					Items  []item
					Cursor string
					Total  int
				}
				check(json.Unmarshal(f.call("GET", base+"&cursor="+url.QueryEscape(cursor), nil, 200).Body.Bytes(), &page))
				if page.Total != len(want) || len(page.Items) != min(pageSize, len(want)-len(got)) || len(page.Items) == 0 {
					t.Fatalf("%s: total %d, page length %d after %d entries", base, page.Total, len(page.Items), len(got))
				}
				for _, it := range page.Items {
					got = append(got, it.Name)
				}
				cursor = page.Cursor
				if cursor == "" {
					break
				}
			}
			if !slices.Equal(got, want) {
				t.Fatalf("%s: wrong size order: %v", base, got)
			}
		}
		slices.Reverse(known)
		slices.Reverse(files)
	}
	if f.s.exists("SELECT 1 FROM folder_sizes") {
		t.Fatal("sorting should never measure a folder")
	}
}

func TestSizeInventoryConcurrentChanges(t *testing.T) {
	// A changed file invalidates its ancestors. Removing a parent also
	// excludes any descendants already visited under the old name.
	var tree sizeInventory
	tree.invalidate([]string{"", "a", "a/b", "a/b/file"}, "a/b/file", true)
	tree.invalidate([]string{"", "a", "a/old"}, "a/old", true)
	tree.invalidate([]string{"", "a", "a/old", "a/old/other"}, "a/old/other", true)
	for _, path := range []string{"", "a", "a/b", "a/old", "a/old/deep/child"} {
		if !tree.stale(path) {
			t.Fatalf("would publish stale total for %q", path)
		}
	}
	for _, path := range []string{"b", "a/b/keep", "a/older", "a/sibling/deep"} {
		if tree.stale(path) {
			t.Fatalf("would discard unchanged total for %q", path)
		}
	}
}
