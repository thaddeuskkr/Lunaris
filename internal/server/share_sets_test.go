package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
)

func (f *fixture) selectionLink(ids []string, password string) (string, string) {
	f.Helper()
	var link struct{ ID, URL string }
	check(json.Unmarshal(f.call("POST", "shares", object{"ids": ids, "password": password, "label": "private label", "permissions": 3, "ttl": 3600}, 200).Body.Bytes(), &link))
	return link.ID, "public/" + strings.TrimPrefix(link.URL, f.origin+"/s/")
}

func TestShareSelection(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	var ids []string
	var page struct {
		Items    []item
		FolderID string
	}
	for _, dir := range []string{"source", "alternate"} {
		check(os.Mkdir(f.file(dir), 0700))
		check(os.WriteFile(f.file(dir+"/same.txt"), []byte(dir), 0600))
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path="+dir, nil, 200).Body.Bytes(), &page))
		ids = append(ids, page.Items[0].ID)
	}
	check(os.WriteFile(f.file("source/sibling"), []byte("secret"), 0600))
	for _, body := range []object{
		{"ids": ids, "id": ids[0]},
		{"ids": ids, "permissions": guestWrite},
		{"ids": ids, "permissions": guestDelete | guestRead},
		{"ids": ids, "permissions": guestReview | guestRead},
		{"ids": []string{ids[0], ids[0]}},
		{"ids": []string{ids[0], page.FolderID}},
		{"ids": []string{ids[0]}},
	} {
		f.call("POST", "shares", body, 400)
	}
	id, link := f.selectionLink(ids, "")
	var links []struct{ Items, Aliases []string }
	check(json.Unmarshal(f.call("GET", "shares", nil, 200).Body.Bytes(), &links))
	if len(links) != 1 || len(links[0].Items) != 2 || len(links[0].Aliases) != 2 || links[0].Items[1] != "alternate/same.txt" || links[0].Aliases[0] != "same.txt" || links[0].Aliases[1] != "same (2).txt" {
		t.Fatalf("owner selection mapping: %+v", links)
	}
	protected, locked := f.selectionLink(ids, "secret test password")
	f.call("GET", locked+"/files", nil, 403)
	c := f.call("POST", locked, object{"password": "secret test password"}, 200).Result().Cookies()[0]
	r := f.request("GET", locked+"/files", nil)
	r.AddCookie(c)
	rec := httptest.NewRecorder()
	f.s.ServeHTTP(rec, r)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "source") {
		t.Fatal(rec.Code, rec.Body.String())
	}
	f.call("DELETE", "shares/"+protected, nil, 200)
	status := map[string]linkAccess{}
	check(json.Unmarshal(f.call("POST", "shares/status", object{"volume": f.vid, "paths": []string{"source/same.txt", "alternate/same.txt", "source/sibling", "source"}}, 200).Body.Bytes(), &status))
	if len(status) != 2 || status["source/same.txt"].Direct != 1 || status["alternate/same.txt"].Permissions != 3 {
		t.Fatal(status)
	}
	f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Paths: []string{"alternate/same.txt"}, Name: "moved.txt"}, 200)
	f.restart()
	f.cookie = ""
	for _, p := range []string{"", "/files", "/files?path=same.txt"} {
		body := f.call("GET", link+p, nil, 200).Body.String()
		for _, hidden := range []string{"source/", "alternate", "sibling", "moved.txt", ids[0], ids[1], "private label"} {
			if strings.Contains(body, hidden) {
				t.Fatal("exposed selection detail", body)
			}
		}
	}
	f.call("GET", link+"/files?cursor=-1", nil, 400)
	for _, p := range []string{"sibling", "alternate/moved.txt", "source/same.txt", "../same.txt", "/same.txt", "moved.txt"} {
		for _, op := range []string{"files", "download", "preview"} {
			f.call("GET", link+"/"+op+"?path="+url.QueryEscape(p), nil, 404)
		}
	}
	f.call("DELETE", link+"/file?path=same.txt", nil, 403)
	f.call("PUT", link+"/file?name=other", []byte("test"), 403)
	f.call("HEAD", link+"/download", nil, 200)
	f.call("GET", link+"/download/alternate/moved.txt", nil, 404)
	f.call("GET", link+"/download/sibling", nil, 404)
	f.call("GET", link+"/download/", nil, 400)
	f.call("GET", link+"/download/same.txt?path=sibling", nil, 400)
	expected := map[string]string{"same.txt": "source", "same (2).txt": "alternate"}
	for name, contents := range expected {
		named := f.call("GET", link+"/download/"+url.PathEscape(name), nil, 200)
		for _, op := range []string{"download", "preview"} {
			w := f.call("GET", link+"/"+op+"?path="+url.QueryEscape(name), nil, 200)
			if op == "download" && (named.Body.String() != contents || named.Header().Get("Content-Disposition") != w.Header().Get("Content-Disposition")) {
				t.Fatal("wrong guest name or contents", named.Header())
			}
			if w.Body.String() != contents || strings.Contains(w.Header().Get("Content-Disposition"), "moved") {
				t.Fatal(name, w.Header(), w.Body.String())
			}
		}
	}
	data := f.call("GET", link+"/download", nil, 200).Body.Bytes()
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	check(err)
	for _, entry := range archive.File {
		file, err := entry.Open()
		check(err)
		body, err := io.ReadAll(file)
		check(err)
		check(file.Close())
		if expected[entry.Name] != string(body) {
			t.Fatal(entry.Name, string(body))
		}
		delete(expected, entry.Name)
	}
	if len(expected) != 0 {
		t.Fatal(expected)
	}
	f.cookie = admin
	f.call("PUT", "shares/"+id, object{"permissions": guestDelete}, 400)
	f.call("PUT", "shares/"+id, object{"permissions": guestRead}, 200)
	f.call("GET", link+"/download", nil, 403)
	f.call("GET", link+"/download/same.txt", nil, 403)
	f.call("GET", link+"/preview?path=same.txt", nil, 200)
	f.call("PUT", "shares/"+id, object{"permissions": guestGet}, 200)
	f.call("GET", link+"/preview?path=same.txt", nil, 403)
	f.call("GET", link+"/files", nil, 403)
	check(os.WriteFile(f.file("alternate/moved.txt"), []byte("unexpected replacement"), 0600))
	f.call("GET", link+"/download?path=same%20%282%29.txt", nil, 404)
	f.call("GET", link+"/download", nil, 404)
	f.call("PUT", "shares/"+id, object{"permissions": guestRead}, 404)
	f.call("POST", "files", f.op("delete", "alternate/moved.txt"), 200)
	f.call("GET", link, nil, 404)
	if len(f.s.rows("SELECT * FROM share_items")) != 0 || len(f.s.rows("SELECT * FROM shares")) != 0 {
		t.Fatal("selection not revoked")
	}
}

func TestShareAdministrationAndExpiry(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	uid := f.post("admin/user", object{"name": "member", "password": "a test account password"})
	member := f.call("POST", "login", object{"name": "member", "password": "a test account password"}, 200).Result().Cookies()[0].Value
	grant := func(rights int) {
		f.cookie = admin
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": rights}, 200)
		f.cookie = member
	}
	grant(List | Read | Share)
	v := f.s.openHome(uid)
	check(os.WriteFile(v.Root.Name()+"/personal.txt", []byte("private"), 0600))
	v.Root.Close()
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+v.ID, nil, 200).Body.Bytes(), &page))
	privateID := page.Items[0].ID
	privateIDLink, privateURL := f.shareLink(privateID, "")
	for _, p := range []string{"a.txt", "b.txt"} {
		check(os.WriteFile(f.file(p), []byte("shared"), 0600))
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	ids := []string{page.Items[0].ID, page.Items[1].ID}
	f.call("POST", "shares", object{"ids": []string{ids[0], privateID}}, 404)
	id, link := f.selectionLink(ids, "")
	f.call("GET", "admin/shares", nil, 403)
	f.call("DELETE", "admin/shares/"+id, nil, 403)
	f.call("PUT", "shares/"+id, object{"permissions": 3, "ttl": -1}, 400)
	f.call("PUT", "shares/"+id, object{"permissions": 3, "ttl": 365*86400 + 1}, 400)
	f.call("PUT", "shares/"+id, object{"permissions": 3, "ttl": 0}, 200)
	if len(f.s.rows("SELECT id FROM shares WHERE id=? AND expires=0", id)) != 1 {
		t.Fatal("permanent link not saved")
	}
	before := now()
	f.call("PUT", "shares/"+id, object{"permissions": 3, "ttl": 86400}, 200)
	f.call("PUT", "shares/"+id, object{"permissions": 3}, 200)
	if len(f.s.rows("SELECT id FROM shares WHERE id=? AND expires BETWEEN ? AND ?", id, before+86400, now()+86400)) != 1 {
		t.Fatal("expiry not retained")
	}
	f.cookie = admin
	f.call("PUT", "rules?volume="+f.vid, driveRules{Folders: []folderRule{{Principal: uid, Path: "b.txt", Rights: 0}}}, 200)
	f.cookie = member
	f.call("GET", link+"/files", nil, 403)
	f.call("GET", link+"/download?path=b.txt", nil, 403)
	f.call("GET", link+"/download", nil, 403)
	f.call("POST", "shares", object{"ids": ids}, 403)
	f.call("PUT", "shares/"+id, object{"permissions": 1}, 403)
	if body := f.call("GET", "shares", nil, 200).Body.String(); strings.Contains(body, "b.txt") {
		t.Fatal("restricted selection path leaked", body)
	}
	f.cookie = admin
	f.call("PUT", "rules?volume="+f.vid, driveRules{Revision: 1}, 200)
	grant(List | Read)
	f.call("GET", link+"/download", nil, 403)
	f.call("PUT", "shares/"+id, object{"permissions": 1, "ttl": 0}, 403)
	grant(0)
	if body := f.call("GET", "shares", nil, 200).Body.String(); strings.Contains(body, "a.txt") || strings.Contains(body, "b.txt") {
		t.Fatal("leaked paths", body)
	}
	grant(List | Read | Share)
	f.call("GET", link+"/download", nil, 200)
	f.cookie = admin
	body := f.call("GET", "admin/shares", nil, 200).Body.String()
	if !strings.Contains(body, id) || !strings.Contains(body, "member") || !strings.Contains(body, "b.txt") {
		t.Fatal(body)
	}
	for _, hidden := range []string{"personal.txt", privateIDLink, privateID, "private label", link[7:]} {
		if strings.Contains(body, hidden) {
			t.Fatal("private share information in admin review", body)
		}
	}
	f.call("DELETE", "admin/shares/"+privateIDLink, nil, 404)
	f.call("GET", privateURL+"/download", nil, 200)
	f.call("DELETE", "admin/shares/"+id, nil, 200)
	f.call("GET", link+"/download", nil, 404)
	f.cookie = member
	run(f.s.db, "UPDATE shares SET expires=? WHERE id=?", now(), privateIDLink)
	f.call("PUT", "shares/"+privateIDLink, object{"permissions": 2, "ttl": 0}, 404)
	f.call("GET", privateURL+"/download", nil, 404)
}
