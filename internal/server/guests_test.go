package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestGuestPermissions(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	check(os.MkdirAll(f.file("private/team/work"), 0700))
	check(os.WriteFile(f.file("private/team/work/notes.txt"), []byte("notes"), 0600))
	check(os.WriteFile(f.file("private/team/old.txt"), []byte("old"), 0600))
	check(os.WriteFile(f.file("private/secret"), []byte("secret"), 0600))
	check(os.Symlink("../secret", f.file("private/team/alias")))
	var page struct {
		FolderID string
		Items    []item
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=private/team", nil, 200).Body.Bytes(), &page))
	folder, file := page.FolderID, page.Items[1].ID
	for _, bad := range []int{0, -1, guestReview, guestReview | guestGet, 32, 63} {
		f.call("POST", "shares", object{"id": folder, "permissions": bad}, 400)
	}
	f.call("POST", "shares", object{"id": file, "permissions": guestWrite}, 400)
	f.call("POST", "shares", object{"id": file, "permissions": guestRead | guestReview}, 400)
	id, link := f.shareLink(folder, "")
	// Simulate a database from before per-link permissions.
	run(f.s.db, "DROP TABLE share_permissions")
	f.restart()
	set := func(rights int) {
		f.cookie = admin
		f.call("PUT", "shares/"+id, object{"permissions": rights}, 200)
		f.cookie = ""
	}
	f.cookie = ""
	f.call("GET", link+"/files", nil, 403)
	f.call("GET", link+"/preview?path=old.txt", nil, 403)
	f.call("GET", link+"/download", nil, 200)
	f.call("GET", link+"/download?path=work/notes.txt", nil, 200)
	if w := f.call("GET", link+"/download/work/notes.txt", nil, 200); w.Body.String() != "notes" || !strings.HasSuffix(w.Header().Get("Content-Disposition"), "filename=notes.txt") {
		t.Fatal(w.Header(), w.Body.String())
	}
	f.call("GET", link+"/download/work", nil, 400)
	f.call("GET", link+"/download/work/notes.txt?path=old.txt", nil, 400)
	f.call("GET", link+"/download/%2E%2E/secret", nil, 400)
	f.call("GET", link+"/download/.lunaris-test", nil, 400)
	f.call("GET", link+"/download/alias", nil, 403)
	f.call("PUT", link+"/file?name=x", []byte("x"), 403)
	f.call("DELETE", link+"/file?path=old.txt", nil, 403)
	set(guestRead)
	got := f.call("GET", link+"/files?path=work", nil, 200).Body.String()
	if strings.Contains(got, "private") || !strings.Contains(got, "work/notes.txt") || strings.Contains(got, f.vid) {
		t.Fatal(got)
	}
	f.call("GET", link+"/download", nil, 403)
	f.call("GET", link+"/download?path=old.txt", nil, 403)
	f.call("GET", link+"/download/work/notes.txt", nil, 403)
	if w := f.call("GET", link+"/preview?path=old.txt", nil, 200); w.Body.String() != "old" || !strings.HasPrefix(w.Header().Get("Content-Disposition"), "inline") {
		t.Fatal(w.Body.String())
	}
	set(guestWrite)
	f.call("GET", link+"/files", nil, 403)
	f.call("GET", link+"/preview?path=old.txt", nil, 403)
	f.call("GET", link+"/download", nil, 403)
	f.call("DELETE", link+"/file?path=old.txt", nil, 403)
	f.call("PUT", link+"/file?name=old.txt", []byte("new"), 200)
	for name, want := range map[string]string{"old.txt": "old", "old (1).txt": "new"} {
		data, e := os.ReadFile(f.file("private/team/" + name))
		if e != nil || string(data) != want {
			t.Fatal(name, e)
		}
	}
	if len(f.s.rows("SELECT * FROM ownership WHERE size=3")) != 1 {
		t.Fatal("unaccounted upload")
	}
	f.call("PUT", link+"/file?path=work&name=x", []byte("x"), 403)
	f.call("PUT", link+"/file?name=../x", []byte("x"), 400)
	set(guestDelete)
	f.call("GET", link+"/files", nil, 403)
	f.call("DELETE", link+"/file?path=work", nil, 400)
	f.call("DELETE", link+"/file?path=old.txt", nil, 200)
	set(15)
	for _, action := range []string{"files", "preview", "download"} {
		f.call("GET", link+"/"+action+"?path=../secret", nil, 400)
		f.call("GET", link+"/"+action+"?path=.lunaris-test", nil, 400)
		f.call("GET", link+"/"+action+"?path=alias", nil, 403)
	}
	f.call("DELETE", link+"/file?path=../secret", nil, 400)
	f.call("DELETE", link+"/file?path=alias", nil, 403)
	f.call("PUT", link+"/file?path=../&name=x", []byte("x"), 400)
	f.call("PUT", link+"/file?path=work&name=test.bin", []byte("data"), 200)
	f.call("GET", link+"/preview?path=work/test.bin", nil, 415)
	f.call("GET", link+"/download?path=work/test.bin", nil, 200)
	f.call("DELETE", link+"/file?path=work/test.bin", nil, 200)
	run(f.s.db, "UPDATE volumes SET quota=1 WHERE id=?", f.vid)
	f.call("PUT", link+"/file?name=full", []byte("large"), 413)
	run(f.s.db, "UPDATE volumes SET quota=0 WHERE id=?", f.vid)
	// Revoking Write while a body is streaming must discard the staging file.
	req := f.request("PUT", link+"/file?name=cancel", []byte("hello"))
	req.Body = io.NopCloser(&duringRead{Reader: bytes.NewReader([]byte("hello")), before: func() { set(guestRead) }})
	rec := httptest.NewRecorder()
	f.s.ServeHTTP(rec, req)
	if _, err := os.Stat(f.file("private/team/cancel")); !os.IsNotExist(err) || rec.Code != 403 || len(f.s.rows("SELECT id FROM uploads WHERE state='guest'")) != 0 {
		t.Fatal("permission change during upload", rec.Code)
	}
}

type duringRead struct {
	io.Reader
	before func()
}

func (r *duringRead) Read(p []byte) (int, error) {
	if r.before != nil {
		r.before()
		r.before = nil
	}
	return r.Reader.Read(p)
}

func TestGuestDelegation(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	uid := f.post("admin/user", object{"name": "publisher", "password": "test member secret"})
	member := f.call("POST", "login", object{"name": "publisher", "password": "test member secret"}, 200).Result().Cookies()[0].Value
	check(os.Mkdir(f.file("drop"), 0700))
	var page struct{ FolderID string }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=drop", nil, 200).Body.Bytes(), &page))
	grant := func(extra int) {
		f.cookie = admin
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List | Read | Share | extra}, 200)
		f.cookie = member
	}
	grant(0)
	f.call("POST", "shares", object{"id": page.FolderID, "permissions": guestDelete}, 403)
	id, link := f.shareLink(page.FolderID, "a long test password")
	f.call("PUT", "shares/"+id, object{"permissions": guestWrite}, 403)
	grant(Write)
	f.call("PUT", "shares/"+id, object{"permissions": guestWrite | guestRead}, 200)
	f.cookie = admin
	f.call("PUT", "shares/"+id, object{"permissions": guestDelete}, 404)
	f.call("GET", link+"/files", nil, 403)
	f.call("PUT", link+"/file?name=test", []byte("hi"), 403)
	unlocked := f.call("POST", link, object{"password": "a long test password"}, 200).Result().Cookies()[0]
	upload := func(want int) {
		r := f.request("PUT", link+"/file?name=guest.txt", []byte("abc"))
		r.AddCookie(unlocked)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("expected %d, got %d: %s", want, w.Code, w.Body.String())
		}
	}
	// Prime the owner's quota before publication, then exercise the cache.
	run(f.s.db, "INSERT INTO user_limits VALUES(?,3)", uid)
	upload(200)
	upload(413)
	if len(f.s.rows("SELECT id FROM uploads WHERE policy='guest'")) != 0 {
		t.Fatal("guest transfer left in owner history")
	}
	grant(0)
	upload(403)
	grant(Write)
	upload(413)
}

func TestGuestPrivateFolder(t *testing.T) {
	f := setup(t)
	home := f.home()
	owner := f.cookie
	f.call("POST", "files", operation{Op: "mkdir", Volume: home, Paths: []string{"Submissions"}}, 200)
	var page struct {
		FolderID string
		Items    []item
	}
	listing := func() {
		check(json.Unmarshal(f.call("GET", "files?volume="+home+"&path=Submissions", nil, 200).Body.Bytes(), &page))
	}
	listing()
	id, link := f.shareLink(page.FolderID, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestWrite}, 200)
	f.cookie = ""
	body := bytes.Repeat([]byte("a"), 300000)
	f.call("PUT", link+"/file?name=sample.txt", body, 200)
	f.cookie = owner
	listing()
	if len(page.Items) != 1 || page.Items[0].Size != int64(len(body)) {
		t.Fatal("private upload missing")
	}
	fileID, fileLink := f.shareLink(page.Items[0].ID, "")
	f.call("PUT", "shares/"+fileID, object{"permissions": guestRead | guestDelete}, 200)
	f.restart()
	f.cookie = ""
	f.call("GET", fileLink+"/download", nil, 403)
	f.call("GET", fileLink+"/preview?path=other.txt", nil, 400)
	f.call("DELETE", fileLink+"/file?path=other.txt", nil, 400)
	if w := f.call("GET", fileLink+"/preview", nil, 200); w.Body.Len() != 262144 {
		t.Fatal("unbounded text preview")
	}
	f.call("DELETE", fileLink+"/file", nil, 200)
	f.call("GET", fileLink, nil, 404)
	f.cookie = owner
	listing()
	if len(page.Items) != 0 {
		t.Fatal("guest deletion failed")
	}
}

func TestGuestUploadRecovery(t *testing.T) {
	f := setup(t)
	var owner string
	check(f.s.db.QueryRow("SELECT id FROM users WHERE name='admin'").Scan(&owner))
	// Simulate interruption during the body, before the link, and after the link.
	for _, name := range []string{"partial", "pending", "published"} {
		j := job{ID: name}
		check(os.WriteFile(f.file(j.part()), []byte("data"), 0600))
		st, err := os.Stat(f.file(j.part()))
		check(err)
		state := "publishing"
		if name == "partial" {
			state = "guest"
		}
		if name == "published" {
			check(os.Link(f.file(j.part()), f.file(name)))
		}
		run(f.s.db, `INSERT INTO uploads(id,uid,vid,path,size,mtime,chunk,policy,ttl,state,target,stamp)
 VALUES(?,?,?,?,4,0,1048576,'guest',0,?,?,?)`, name, owner, f.vid, name, state, name, stamp(st))
		f.call("GET", "uploads/"+name, nil, 404)
	}
	if got := f.call("GET", "uploads", nil, 200).Body.String(); strings.TrimSpace(got) != "[]" {
		t.Fatal("guest transfers visible to owner", got)
	}
	f.restart()
	deadline := time.Now().Add(5 * time.Second)
	for len(f.s.rows("SELECT id FROM uploads")) != 0 {
		if time.Now().After(deadline) {
			t.Fatal("guest transfer left after recovery")
		}
		time.Sleep(10 * time.Millisecond)
	}
	for _, name := range []string{"partial", "pending", "published"} {
		if _, err := os.Stat(f.file(job{ID: name}.part())); !os.IsNotExist(err) {
			t.Fatal("guest staging file left after recovery", name)
		}
		if name != "published" {
			if _, err := os.Stat(f.file(name)); !os.IsNotExist(err) {
				t.Fatal("published incomplete file", name)
			}
		}
	}
	if data, err := os.ReadFile(f.file("published")); err != nil || string(data) != "data" {
		t.Fatal("lost published file", err)
	}
	if len(f.s.rows("SELECT 1 FROM ownership WHERE uid=? AND size=4", owner)) != 1 {
		t.Fatal("lost guest upload attribution")
	}
}
