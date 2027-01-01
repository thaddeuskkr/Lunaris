package server

import (
	"encoding/json"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDirectShares(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	const pass = "test account secret"
	create := func(name, email string) string {
		return f.post("admin/user", object{"name": name, "email": email, "password": pass})
	}
	login := func(name string) string {
		return f.call("POST", "login", object{"name": name, "password": pass}, 200).Result().Cookies()[0].Value
	}
	sender := create("sender", "")
	reader := create("reader", "person@example.test")
	readerCookie := login("reader")
	senderCookie := login("sender")
	f.call("POST", "admin/user", object{"id": reader, "name": "reader", "email": "not an address"}, 400)
	f.call("POST", "admin/user", object{"id": reader, "name": "reader"}, 200)
	run(f.s.db, "INSERT INTO users(id,name,subject) VALUES('external','Pat Smith','private-subject')")
	run(f.s.db, "INSERT INTO oidc_profiles VALUES('external','pats','pat@example.test','')")
	run(f.s.db, "INSERT INTO users(id,name,subject) VALUES('fallback','hidden@example.test','oidc-user'),('subonly','secret-sub',?)", "issuer\x00secret-sub")
	run(f.s.db, "INSERT INTO oidc_profiles VALUES('fallback','hidden@example.test','hidden@example.test','')")
	check(os.MkdirAll(f.file("top/Photos/restricted"), 0700))
	check(os.WriteFile(f.file("top/Photos/restricted/private.txt"), []byte("restricted"), 0600))
	f.call("PUT", "rules?volume="+f.vid, driveRules{Folders: []folderRule{{Principal: sender, Path: "top/Photos/restricted", Rights: List | Read}}}, 200)
	check(os.MkdirAll(f.file("top/Photos/sub"), 0700))
	check(os.WriteFile(f.file("top/Photos/sub/a.txt"), []byte("hello"), 0600))
	check(os.WriteFile(f.file("top/secret.txt"), []byte("not shared"), 0600))
	check(os.Symlink("../../secret.txt", f.file("top/Photos/sub/escape")))
	var page struct {
		Items    []item
		FolderID string
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=top/Photos", nil, 200).Body.Bytes(), &page))
	fid := page.FolderID
	input := object{"ids": []string{fid}, "recipients": []string{reader}}
	grant := func(rights int) {
		f.cookie = admin
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": sender, "rights": rights}, 200)
		f.cookie = senderCookie
	}
	grant(List | Read)
	f.call("POST", "share-users", object{"item": fid, "query": "re"}, 403)
	f.call("POST", "direct-shares", input, 403)
	grant(List | Read | Share)
	search := func(q string) string {
		return f.call("POST", "share-users", object{"item": fid, "query": q}, 200).Body.String()
	}
	for _, q := range []string{"REA", "Person@EXAMPLE.test", "pats", "pat@example.test", "hidden@example.test"} {
		result := search(q)
		if !strings.Contains(result, `"id"`) || !strings.Contains(result, "@") || strings.Contains(result, "subject") || strings.Contains(result, "password") {
			t.Fatalf("unexpected search result %s", result)
		}
	}
	if !strings.Contains(search("hidden"), "fallback") || strings.Contains(search("secret-sub"), "subonly") {
		t.Fatal("expected email lookup and a private provider subject")
	}
	if strings.Contains(search("sender"), sender) || strings.Contains(search("%_"), reader) {
		t.Fatal("self or wildcard search")
	}
	f.call("POST", "direct-shares", object{"ids": []string{fid}, "recipients": []string{reader, sender}}, 400)
	if f.s.exists("SELECT 1 FROM direct_shares") {
		t.Fatal("partial grant")
	}
	f.call("POST", "direct-shares", input, 200)
	f.call("POST", "direct-shares", input, 200)
	if f.s.exists("SELECT 1 FROM shares") {
		t.Fatal("created a public link")
	}
	var sent []struct{ ID, Location string }
	check(json.Unmarshal(f.call("GET", "direct-shares?sent=1&item="+fid, nil, 200).Body.Bytes(), &sent))
	if len(sent) != 1 || !strings.Contains(sent[0].Location, "top/Photos") {
		t.Fatal(sent)
	}
	id := sent[0].ID
	endpoint := "direct-shares/" + id
	f.cookie = ""
	f.call("GET", endpoint, nil, 401)
	f.call("GET", "public/"+id, nil, 404)
	f.call("GET", "direct-shares", nil, 401)
	f.cookie = admin
	f.call("GET", endpoint, nil, 404)
	f.call("DELETE", endpoint, nil, 404)
	f.cookie = readerCookie
	f.call("GET", "items/"+fid, nil, 403)
	f.call("GET", "files?volume="+f.vid, nil, 403)
	if list := f.call("GET", "direct-shares", nil, 200).Body.String(); !strings.Contains(list, "Photos") || strings.Contains(list, "top/") || strings.Contains(list, fid) {
		t.Fatal(list)
	}
	f.restart()
	f.call("GET", endpoint, nil, 200)
	if listing := f.call("GET", endpoint+"/files", nil, 200).Body.String(); strings.Contains(listing, "restricted") {
		t.Fatal(listing)
	}
	f.call("GET", endpoint+"/download?path=restricted/private.txt", nil, 403)
	f.call("GET", endpoint+"/files?path=sub", nil, 200)
	f.call("GET", endpoint+"/download?path=../secret.txt", nil, 400)
	f.call("GET", endpoint+"/download?path=sub/escape", nil, 403)
	for _, action := range []string{"/preview", "/download"} {
		if got := f.call("GET", endpoint+action+"?path=sub/a.txt", nil, 200).Body.String(); got != "hello" {
			t.Fatal(got)
		}
	}
	f.call("DELETE", endpoint, nil, 404)
	grant(List | Read)
	f.cookie = readerCookie
	f.call("GET", endpoint+"/files", nil, 403)
	if strings.Contains(f.call("GET", "direct-shares", nil, 200).Body.String(), "Photos") {
		t.Fatal("disclosed unavailable folder")
	}
	grant(List | Read | Share)
	f.call("DELETE", endpoint, nil, 200)
	f.cookie = readerCookie
	f.call("GET", endpoint+"/download?path=sub/a.txt", nil, 404)
}

func (f *fixture) expectRecipients(vid, path string, want map[string]int) {
	f.Helper()
	var info struct {
		Recipients []struct {
			ID, Name string
			Rights   int
		}
	}
	body := f.call("GET", "access?volume="+vid+"&path="+url.QueryEscape(path), nil, 200).Body
	check(json.Unmarshal(body.Bytes(), &info))
	got := map[string]int{}
	for _, person := range info.Recipients {
		if person.ID == "" {
			f.Fatal("missing grant ID")
		}
		got[person.Name] = person.Rights
	}
	if !maps.Equal(got, want) || len(info.Recipients) != len(want) || strings.Contains(body.String(), `"email"`) {
		f.Fatalf("expected recipients %v for %q, got %s", want, path, body)
	}
}

func TestDirectShareIdentity(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	reader := f.post("admin/user", object{"name": "reader", "password": "reader-secret"})
	cookie := f.call("POST", "login", object{"name": "reader", "password": "reader-secret"}, 200).Result().Cookies()[0].Value
	check(os.WriteFile(f.file("a.txt"), []byte("first"), 0600))
	check(os.WriteFile(f.file("b.txt"), []byte("second"), 0600))
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	ids := []string{page.Items[0].ID, page.Items[1].ID}
	f.call("POST", "direct-shares", object{"ids": ids, "recipients": []string{reader}}, 200)
	var id string
	check(f.s.db.QueryRow("SELECT id FROM direct_shares WHERE fid=?", ids[0]).Scan(&id))
	f.cookie = cookie
	if result := f.call("GET", "direct-shares/"+id+"/download", nil, 200).Body.String(); result != "first" {
		t.Fatal(result)
	}
	check(os.WriteFile(f.file("a.txt"), []byte("replacement"), 0600))
	f.call("GET", "direct-shares/"+id+"/download", nil, 404)
	if list := f.call("GET", "direct-shares", nil, 200).Body.String(); strings.Contains(list, "a.txt") || !strings.Contains(list, "b.txt") {
		t.Fatal(list)
	}
	f.cookie = admin
	var status map[string]linkAccess
	check(json.Unmarshal(f.call("POST", "shares/status", object{"volume": f.vid, "paths": []string{"a.txt", "b.txt", "b.txt"}}, 200).Body.Bytes(), &status))
	if len(status) != 1 || status["b.txt"] != (linkAccess{Recipients: 1}) {
		t.Fatalf("unexpected status after replacement: %+v", status)
	}
	f.expectRecipients(f.vid, "a.txt", nil)
	f.expectRecipients(f.vid, "b.txt", map[string]int{"reader": directView})
}

func TestDirectShareStatus(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	password := "test reader password"
	reader := f.post("admin/user", object{"name": "reader", "password": password})
	other := f.post("admin/user", object{"name": "other", "password": password})
	check(os.WriteFile(f.file("report.txt"), []byte("report"), 0600))
	via := f.shareItem(f.vid, reader, directView|directDelegate)
	f.cookie = f.call("POST", "login", object{"name": "reader", "password": password}, 200).Result().Cookies()[0].Value
	f.call("POST", "direct-shares", object{"via": via, "recipients": []string{other}}, 200)
	f.cookie = admin
	expect := func(count int) {
		t.Helper()
		var status map[string]linkAccess
		body := f.call("POST", "shares/status", object{"volume": f.vid, "paths": []string{"report.txt"}}, 200).Body.Bytes()
		check(json.Unmarshal(body, &status))
		if status["report.txt"] != (linkAccess{Recipients: count}) || count == 0 && len(status) != 0 {
			t.Fatalf("expected %d recipients, got %s", count, body)
		}
	}
	expect(2)
	f.expectRecipients(f.vid, "report.txt", map[string]int{"reader": directView | directDelegate, "other": directView})
	run(f.s.db, "UPDATE users SET disabled=1 WHERE id=?", other)
	expect(1)
	f.expectRecipients(f.vid, "report.txt", map[string]int{"reader": directView | directDelegate})
	run(f.s.db, "UPDATE users SET disabled=0 WHERE id=?", other)
	run(f.s.db, "UPDATE users SET disabled=1 WHERE id=?", reader)
	expect(0)
	f.expectRecipients(f.vid, "report.txt", nil)
	run(f.s.db, "UPDATE users SET disabled=0 WHERE id=?", reader)
	f.call("PUT", "direct-shares/"+via, object{"rights": directView}, 200)
	expect(1)
	f.expectRecipients(f.vid, "report.txt", map[string]int{"reader": directView})
	f.call("DELETE", "direct-shares/"+via, nil, 200)
	expect(0)
	f.expectRecipients(f.vid, "report.txt", nil)
}

func TestDirectSharePrivateFolder(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	reader := f.post("admin/user", object{"name": "reader", "password": "reader-secret"})
	home := f.home()
	root := f.file(filepath.Join(personalDir, home))
	check(os.Mkdir(filepath.Join(root, "album"), 0700))
	var page struct{ FolderID string }
	check(json.Unmarshal(f.call("GET", "files?volume="+home+"&path=album", nil, 200).Body.Bytes(), &page))
	f.call("POST", "direct-shares", object{"ids": []string{page.FolderID}, "recipients": []string{reader}}, 200)
	var id string
	check(f.s.db.QueryRow("SELECT id FROM direct_shares WHERE recipient=?", reader).Scan(&id))
	if plan := f.call("POST", "uploads/plan", object{"volume": home, "files": []object{{"path": "album/notes.txt", "size": 5}}}, 200).Body.String(); !strings.Contains(plan, "shared folder") || strings.Contains(plan, "public link") {
		t.Fatal(plan)
	}
	check(os.WriteFile(filepath.Join(root, "album", "notes.txt"), []byte("hello"), 0600))
	f.expectRecipients(home, "album", map[string]int{"reader": directView})
	f.expectRecipients(home, "album/notes.txt", nil)
	f.cookie = f.call("POST", "login", object{"name": "reader", "password": "reader-secret"}, 200).Result().Cookies()[0].Value
	f.call("GET", "files?volume="+home, nil, 403)
	if list := f.call("GET", "direct-shares", nil, 200).Body.String(); !strings.Contains(list, "album") || strings.Contains(list, home) {
		t.Fatal(list)
	}
	if got := f.call("GET", "direct-shares/"+id+"/download?path=notes.txt", nil, 200).Body.String(); got != "hello" {
		t.Fatal(got)
	}
	f.cookie = admin
	f.call("POST", "admin/user", object{"id": reader, "remove": true}, 200)
	if f.s.exists("SELECT 1 FROM direct_shares WHERE id=?", id) {
		t.Fatal("account removal kept the grant")
	}
}

func TestSharePictures(t *testing.T) {
	f := setup(t)
	c := *f.s.settings.Load()
	c.OIDC.Issuer = "https://id.example/tenant"
	f.s.settings.Store(&c)
	create := func(name, picture string) string {
		return f.s.syncIdentity("subject-"+name, oidcProfile{Name: name, Picture: picture}, nil)
	}
	viewer := create("Viewer", "https://cdn.example/viewer")
	ids := []string{
		create("Recipient One", "https://id.example/one"),
		create("Recipient Two", "https://cdn.example/two"),
		create("Recipient Three", "https://other.example/three"),
	}
	check(os.WriteFile(f.file("report.txt"), []byte("hello"), 0600))
	via := f.shareItem(f.vid, viewer, directView|directDelegate)
	access := "access?volume=" + f.vid + "&path=report.txt"
	if strings.Contains(f.call("GET", access, nil, 200).Body.String(), `"picture"`) ||
		strings.Contains(f.call("GET", access+"&pictures=1", nil, 200).Body.String(), "cdn.example") {
		t.Fatal("untrusted recipient photo in item details")
	}
	run(f.s.db, "UPDATE sessions SET uid=? WHERE id=?", viewer, digest(f.cookie))

	search := object{"via": via, "query": "recipient"}
	people := f.call("POST", "share-users?pictures=1", search, 200).Body.String()
	f.call("POST", "direct-shares", object{"via": via, "recipients": ids}, 200)
	sent := "direct-shares?sent=1&via=" + via
	grants := f.call("GET", sent+"&pictures=1", nil, 200).Body.String()
	for _, result := range []string{people, grants} {
		if !strings.Contains(result, `"picture":"https://id.example/one"`) || !strings.Contains(result, `"picture":"https://cdn.example/two"`) || strings.Contains(result, "other.example") {
			t.Fatalf("unexpected shared pictures: %s", result)
		}
	}
	if strings.Contains(f.call("GET", sent, nil, 200).Body.String(), `"picture"`) ||
		strings.Contains(f.call("POST", "share-users", search, 200).Body.String(), `"picture"`) {
		t.Fatal("pictures should be opt-in")
	}
	run(f.s.db, "UPDATE sessions SET uid=(SELECT uid FROM direct_shares WHERE id=?) WHERE id=?", via, digest(f.cookie))
	details := f.call("GET", access+"&pictures=1", nil, 200).Body.String()
	if !strings.Contains(details, `"picture":"https://id.example/one"`) || strings.Contains(details, "cdn.example") || strings.Contains(details, "other.example") {
		t.Fatalf("unexpected recipient photos in item details: %s", details)
	}
	run(f.s.db, "UPDATE sessions SET uid=? WHERE id=?", viewer, digest(f.cookie))
	run(f.s.db, "UPDATE direct_shares SET rights=? WHERE id=?", directView, via)
	f.call("POST", "share-users?pictures=1", search, 403)
}
