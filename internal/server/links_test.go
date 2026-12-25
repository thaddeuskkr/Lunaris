package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func (f *fixture) shareLink(fid, password string) (string, string) {
	f.Helper()
	var link struct {
		ID, URL string
		Expires int64
	}
	check(json.Unmarshal(f.call("POST", "shares", object{"id": fid, "password": password, "ttl": 3600}, 200).Body.Bytes(), &link))
	secret := strings.TrimPrefix(link.URL, f.s.Config.URL+"/s/")
	if len(secret) != 48 || link.Expires <= now() || link.ID == secret {
		f.Fatal("wrong link response")
	}
	if len(f.s.rows("SELECT 1 FROM shares WHERE id=? AND secret=?", link.ID, digest(secret))) != 1 {
		f.Fatal("link secret must be hashed")
	}
	return link.ID, "public/" + secret
}

func TestLinks(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	check(os.MkdirAll(f.file("parent/docs"), 0700))
	check(os.WriteFile(f.file("parent/docs/notes.txt"), []byte("hello"), 0600))
	check(os.WriteFile(f.file("parent/secret"), []byte("secret"), 0600))
	check(os.Symlink("../secret", f.file("parent/docs/alias")))
	check(os.WriteFile(f.file("parent/docs/.lunaris-test"), []byte("hidden"), 0600))
	var page struct {
		Items    []item
		FolderID string
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=parent/docs", nil, 200).Body.Bytes(), &page))
	fid, dir := page.Items[0].ID, page.FolderID
	f.call("GET", "items/"+dir, nil, 200)
	f.call("GET", "downloads/"+fid, nil, 200)
	f.call("POST", "shares", object{"id": fid, "ttl": -1}, 400)
	f.call("POST", "shares", object{"id": fid, "password": "short"}, 400)
	uid := f.post("admin/user", object{"name": "member", "password": "a test account password"})
	member := f.call("POST", "login", object{"name": "member", "password": "a test account password"}, 200).Result().Cookies()[0].Value
	grant := func(rights int) {
		f.cookie = admin
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": rights}, 200)
		f.cookie = member
	}
	grant(List)
	f.call("GET", "items/"+fid, nil, 403)
	f.call("GET", "items/"+dir, nil, 200)
	f.call("GET", "downloads/"+fid, nil, 403)
	grant(Read)
	f.call("GET", "downloads/"+dir, nil, 403)
	f.call("GET", "items/"+fid, nil, 403)
	grant(List | Read)
	f.call("GET", "items/"+fid, nil, 200)
	f.call("POST", "shares", object{"id": fid}, 403)
	grant(List | Read | Share)
	id, public := f.shareLink(fid, "")
	_, folder := f.shareLink(dir, "")
	if body := f.call("GET", "shares", nil, 200).Body.String(); strings.Contains(body, public[7:]) || !strings.Contains(body, "notes.txt") {
		t.Fatal("wrong link list")
	}
	f.cookie = admin
	f.call("DELETE", "shares/"+id, nil, 404)
	f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Paths: []string{"parent/docs"}, Name: "moved"}, 200)
	f.restart()
	if !strings.Contains(f.call("GET", "items/"+fid, nil, 200).Body.String(), "parent/moved/notes.txt") {
		t.Fatal("stale bookmark")
	}
	f.cookie = ""
	f.call("GET", "items/"+fid, nil, 401)
	f.call("GET", "downloads/"+fid, nil, 401)
	f.call("GET", "shares", nil, 401)
	f.call("POST", "shares", object{"id": fid}, 401)
	f.call("GET", "public/"+id, nil, 404)
	if got := f.call("GET", public+"/download", nil, 200).Body.String(); got != "hello" {
		t.Fatal(got)
	}
	check(os.WriteFile(f.file("parent/moved/added"), nil, 0600))
	data := f.call("GET", folder+"/download", nil, 200).Body.Bytes()
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	check(err)
	names := map[string]bool{"moved/": true, "moved/notes.txt": true, "moved/added": true}
	for _, file := range z.File {
		if !names[file.Name] {
			t.Fatal(file.Name)
		}
		delete(names, file.Name)
	}
	if len(names) != 0 {
		t.Fatal(names)
	}
	grant(List | Read)
	f.call("GET", public+"/download", nil, 403)
	grant(All)
	run(f.s.db, "UPDATE users SET disabled=1 WHERE id=?", uid)
	f.call("GET", public+"/download", nil, 404)
	run(f.s.db, "UPDATE users SET disabled=0 WHERE id=?", uid)
	check(os.WriteFile(f.file("parent/moved/notes.txt"), []byte("replacement"), 0600))
	f.call("GET", public+"/download", nil, 404)
	f.call("POST", "files", f.op("delete", "parent/moved"), 200)
	f.call("GET", folder+"/download", nil, 404)
	if len(f.s.rows("SELECT id FROM shares")) != 0 {
		t.Fatal("orphan shares")
	}
}

func TestPrivateLinkPassword(t *testing.T) {
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	v := f.s.openHome(uid)
	check(os.WriteFile(v.Root.Name()+"/personal.txt", []byte("my file"), 0600))
	v.Root.Close()
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+v.ID, nil, 200).Body.Bytes(), &page))
	fid := page.Items[0].ID
	id, link := f.shareLink(fid, "password for test")
	expiring, second := f.shareLink(fid, "")
	admin := f.cookie
	f.cookie = ""
	if got := f.call("GET", link, nil, 200).Body.String(); strings.Contains(got, "personal") || !strings.Contains(got, "locked") {
		t.Fatal(got)
	}
	f.call("GET", link+"/download", nil, 403)
	f.call("POST", link, object{"password": "incorrect"}, 403)
	c := f.call("POST", link, object{"password": "password for test"}, 200).Result().Cookies()[0]
	if !c.HttpOnly || c.Path != "/api/v1/"+link || c.SameSite != http.SameSiteLaxMode {
		t.Fatal("wrong cookie scope")
	}
	read := func(want int) {
		r := f.request("GET", link+"/download", nil)
		r.AddCookie(c)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want || want == 200 && w.Body.String() != "my file" {
			t.Fatalf("response %d %s", w.Code, w.Body.String())
		}
	}
	read(200)
	f.cookie = admin
	f.call("DELETE", "shares/"+id, nil, 200)
	read(404)
	f.call("GET", second+"/download", nil, 200)
	run(f.s.db, "UPDATE shares SET expires=? WHERE id=?", now(), expiring)
	f.call("GET", second, nil, 404)
	f.call("GET", second+"/download", nil, 404)
}
