package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"mime"
	"net/http"
	"net/http/httptest"
	"net/url"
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
	secret := strings.TrimPrefix(link.URL, f.origin+"/s/")
	if len(secret) != 48 || link.Expires <= now() || link.ID == secret {
		f.Fatal("wrong link response")
	}
	if len(f.s.rows("SELECT 1 FROM shares WHERE id=? AND secret=?", link.ID, digest(secret))) != 1 {
		f.Fatal("link secret must be hashed")
	}
	return link.ID, "public/" + secret
}

func TestNamedPublicDownload(t *testing.T) {
	f := setup(t)
	f.origin = "https://files.example:9443"
	const name = "東京 100% + #1?.txt"
	check(os.Mkdir(f.file("private"), 0700))
	fid := strings.TrimPrefix(mediaFile(f, "private/"+name, []byte("example")), "files/")
	var link struct{ ID, URL, DownloadURL string }
	check(json.Unmarshal(f.call("POST", "shares", object{"id": fid}, 200).Body.Bytes(), &link))
	public := "public/" + strings.TrimPrefix(link.URL, f.origin+"/s/")
	named := public + "/download/" + url.PathEscape(name)
	if link.DownloadURL != f.origin+"/api/v1/"+named {
		t.Fatal("expected a direct URL with just the escaped filename")
	}
	var preview struct{ URL, DownloadURL string }
	check(json.Unmarshal(f.call("POST", "shares", object{"id": fid, "permissions": guestRead}, 200).Body.Bytes(), &preview))
	if preview.DownloadURL != "" {
		t.Fatal("preview-only share returned a download link")
	}
	f.call("GET", "public/"+strings.TrimPrefix(preview.URL, f.origin+"/s/")+"/download/"+url.PathEscape(name), nil, 403)
	admin := f.cookie
	f.cookie = ""
	head := f.call("HEAD", named, nil, 200)
	disposition := head.Header().Get("Content-Disposition")
	if !strings.Contains(disposition, "filename*=") || !strings.Contains(disposition, `filename="`+name+`"`) {
		t.Fatal("missing UTF-8 or legacy filename", disposition)
	}
	kind, params, err := mime.ParseMediaType(disposition)
	if err != nil || kind != "attachment" || params["filename"] != name || head.Body.Len() != 0 || head.Header().Get("Content-Length") != "7" {
		t.Fatal(head.Header())
	}
	full := f.call("GET", named, nil, 200)
	if full.Body.String() != "example" || full.Header().Get("Content-Disposition") != head.Header().Get("Content-Disposition") || full.Header().Get("ETag") == "" {
		t.Fatal("unexpected download response", full.Header())
	}
	r := f.request("GET", named, nil)
	r.Header = http.Header{"Range": {"bytes=2-"}, "If-Range": {full.Header().Get("ETag")}}
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, r)
	if w.Code != 206 || w.Body.String() != "ample" || w.Header().Get("Content-Range") != "bytes 2-6/7" {
		t.Fatal("resume failed", w.Code, w.Header())
	}
	f.call("GET", public+"/download/disguised.exe", nil, 404)
	f.call("GET", public+"/download/private/"+url.PathEscape(name), nil, 404)
	f.call("GET", named+"?path=other", nil, 400)
	f.call("GET", public+"/download/", nil, 400)
	var downloads, views int
	check(f.s.db.QueryRow("SELECT downloads,views FROM share_activity WHERE share=?", link.ID).Scan(&downloads, &views))
	if downloads != 2 || views != 0 {
		t.Fatal("incorrect activity", downloads, views)
	}
	f.cookie = admin
	f.call("PUT", "shares/"+link.ID, object{"permissions": guestRead}, 200)
	if strings.Contains(f.call("GET", public, nil, 200).Body.String(), "downloadUrl") {
		t.Fatal("download address still offered after permission removal")
	}
	f.call("HEAD", named, nil, 403)
	f.call("GET", named, nil, 403)
	f.call("PUT", "shares/"+link.ID, object{"permissions": guestGet}, 200)
	f.call("GET", named, nil, 200)
	f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Paths: []string{"private/" + name}, Name: "updated.txt"}, 200)
	f.call("GET", named, nil, 404)
	var updated struct{ DownloadURL string }
	check(json.Unmarshal(f.call("GET", public, nil, 200).Body.Bytes(), &updated))
	if updated.DownloadURL != f.origin+"/api/v1/"+public+"/download/updated.txt" {
		t.Fatal("public metadata did not reflect the rename")
	}
	f.call("GET", public+"/download/updated.txt", nil, 200)
	f.call("DELETE", "shares/"+link.ID, nil, 200)
	f.call("GET", public+"/download/updated.txt", nil, 404)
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
	f.call("GET", public+"/download/notes.txt", nil, 403)
	grant(All)
	run(f.s.db, "UPDATE users SET disabled=1 WHERE id=?", uid)
	f.call("GET", public+"/download", nil, 404)
	run(f.s.db, "UPDATE users SET disabled=0 WHERE id=?", uid)
	check(os.WriteFile(f.file("parent/moved/notes.txt"), []byte("replacement"), 0600))
	f.call("GET", public+"/download", nil, 404)
	f.call("GET", public+"/download/notes.txt", nil, 404)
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
	f.call("GET", link+"/download/personal.txt", nil, 403)
	f.call("POST", link, object{"password": "incorrect"}, 403)
	c := f.call("POST", link, object{"password": "password for test"}, 200).Result().Cookies()[0]
	if !c.HttpOnly || c.Path != "/api/v1/"+link || c.SameSite != http.SameSiteLaxMode {
		t.Fatal("wrong cookie scope")
	}
	read := func(want int) {
		for _, route := range []string{"/download", "/download/personal.txt"} {
			r := f.request("GET", link+route, nil)
			r.AddCookie(c)
			w := httptest.NewRecorder()
			f.s.ServeHTTP(w, r)
			if w.Code != want || want == 200 && w.Body.String() != "my file" {
				t.Fatalf("response %d %s", w.Code, w.Body.String())
			}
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
	f.call("GET", second+"/download/personal.txt", nil, 404)
}

func TestShareLabelsAndPreview(t *testing.T) {
	f := setup(t)
	check(os.WriteFile(f.file("report.PDF"), []byte("report"), 0600))
	check(os.WriteFile(f.file("report.txt"), []byte("notes"), 0600))
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	pdf, txt := page.Items[0].ID, page.Items[1].ID
	f.call("POST", "shares", object{"id": pdf, "permissions": guestRead}, 400)
	f.call("POST", "shares", object{"id": pdf, "label": strings.Repeat("é", 81)}, 400)
	f.call("POST", "shares", object{"id": pdf, "label": "no\nline"}, 400)
	create := func(fid, label string, permissions int) (string, string) {
		var link struct{ ID, URL, Label string }
		check(json.Unmarshal(f.call("POST", "shares", object{"id": fid, "permissions": permissions, "label": label}, 200).Body.Bytes(), &link))
		if link.Label != label {
			t.Fatal("missing link label")
		}
		return link.ID, "public/" + strings.TrimPrefix(link.URL, f.origin+"/s/")
	}
	first, firstURL := create(pdf, "Customer", guestGet)
	second, secondURL := create(pdf, "Colleague", guestGet)
	_, textURL := create(txt, "Proofreading", guestRead)
	f.call("PUT", "shares/"+first, object{"permissions": guestRead, "label": "Invalid"}, 400)
	f.call("PUT", "shares/"+second, object{"permissions": guestGet, "label": "Review"}, 200)
	f.call("PUT", "shares/"+second, object{"permissions": guestGet}, 200)
	f.restart()
	history := f.call("GET", "shares", nil, 200).Body.String()
	for _, name := range []string{"Customer", "Review", "Proofreading"} {
		if !strings.Contains(history, name) {
			t.Fatal("missing label", name)
		}
	}
	f.call("DELETE", "shares/"+first, nil, 200)
	if len(f.s.rows("SELECT share FROM share_labels WHERE share=?", first)) > 0 {
		t.Fatal("orphan label")
	}
	f.cookie = ""
	f.call("GET", firstURL, nil, 404)
	if body := f.call("GET", secondURL, nil, 200).Body.String(); strings.Contains(body, "Review") || strings.Contains(body, second) || strings.Contains(body, "label") {
		t.Fatal("private metadata visible")
	}
	f.call("HEAD", secondURL+"/download", nil, 200)
	f.call("GET", secondURL+"/download", nil, 200)
	f.call("GET", textURL+"/preview", nil, 200)
	f.call("GET", textURL+"/download", nil, 403)
}

func TestShareStatus(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	check(os.MkdirAll(f.file("team/reports"), 0700))
	check(os.WriteFile(f.file("team/reports/file.txt"), []byte("yes"), 0600))
	var page struct {
		Items    []item
		FolderID string
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=team/reports", nil, 200).Body.Bytes(), &page))
	dir, file := page.FolderID, page.Items[0].ID
	path := "team/reports/file.txt"
	status := func(code int) map[string]linkAccess {
		var results map[string]linkAccess
		body := f.call("POST", "shares/status", object{"volume": f.vid, "paths": []string{"team", "team/reports", path, "team/reports2/file.txt"}}, code).Body.Bytes()
		if code == 200 {
			check(json.Unmarshal(body, &results))
		}
		return results
	}
	uid := f.post("admin/user", object{"name": "member", "password": "test member secret"})
	recipient := f.post("admin/user", object{"name": "recipient", "password": "recipient secret"})
	member := f.call("POST", "login", object{"name": "member", "password": "test member secret"}, 200).Result().Cookies()[0].Value
	grant := func(rights int) {
		f.cookie = admin
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": rights}, 200)
		f.cookie = member
	}
	grant(All)
	f.call("POST", "direct-shares", object{"ids": []string{dir}, "recipients": []string{recipient}, "rights": map[string]int{recipient: directUpload}}, 200)
	if shares := status(200); len(shares) != 1 || shares["team/reports"] != (linkAccess{Recipients: 1}) {
		t.Fatalf("account share leaked to another path or public link counts: %+v", shares)
	}
	f.expectRecipients(f.vid, "team/reports", map[string]int{"recipient": directUpload})
	f.expectRecipients(f.vid, path, nil)
	f.post("shares", object{"id": dir, "permissions": guestWrite})
	id, link := f.shareLink(dir, "")
	f.post("shares", object{"id": file, "permissions": guestRead})
	results := status(200)
	if len(results) != 2 || results[path] != (linkAccess{Direct: 1, Inherited: 1, Permissions: guestRead | guestGet, Ancestor: "team/reports"}) || results["team/reports"].Direct != 2 || results["team/reports"].Recipients != 1 {
		t.Fatalf("incorrect link status %+v", results)
	}
	f.call("POST", "direct-shares", object{"ids": []string{file}, "recipients": []string{recipient}, "rights": map[string]int{recipient: directView | directEdit}}, 200)
	f.expectRecipients(f.vid, path, map[string]int{"recipient": directView | directEdit})
	f.cookie = admin
	if len(status(200)) != 0 {
		t.Fatal("other owner's links visible to admin")
	}
	f.expectRecipients(f.vid, "team/reports", nil)
	f.cookie = ""
	status(401)
	f.call("HEAD", link+"/download", nil, 200)
	f.call("HEAD", link+"/download?path=missing", nil, 404)
	grant(List | Read | Share)
	if folder := status(200)["team/reports"]; folder.Direct != 1 || folder.Recipients != 0 {
		t.Fatal("ineffective grant counted")
	}
	f.expectRecipients(f.vid, "team/reports", nil)
	f.expectRecipients(f.vid, path, map[string]int{"recipient": directView})
	f.call("DELETE", "shares/"+id, nil, 200)
	check(os.WriteFile(f.file(path), []byte("replacement"), 0600))
	if len(status(200)) != 0 {
		t.Fatal("replaced file or revoked link still listed")
	}
	grant(Read)
	status(403)
}

func TestBrowserDownloadErrors(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("folder"), 0700))
	var page struct{ FolderID string }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=folder", nil, 200).Body.Bytes(), &page))
	_, link := f.shareLink(page.FolderID, "")
	back := `href="/s/` + strings.TrimPrefix(link, "public/") + `"`
	for path, want := range map[string]string{"downloads/unknown": `href="/"`, link + "/download?path=missing": back, link + "/download/missing": back} {
		w := f.call("GET", path, nil, 404)
		if w.Header().Get("Content-Type") != "application/json" || !strings.Contains(w.Body.String(), `"error"`) {
			t.Fatal("expected API error")
		}
		r := f.request("GET", path, nil)
		r.Header.Set("Accept", "text/html,application/xhtml+xml")
		w = httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != 404 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") || w.Header().Get("Content-Disposition") != "" || !strings.Contains(w.Body.String(), want) {
			t.Fatalf("expected browser download error and return path, got %d %s", w.Code, w.Body.String())
		}
	}
}
