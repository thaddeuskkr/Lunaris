package server

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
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
