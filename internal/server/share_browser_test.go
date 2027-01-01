package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestSharedBrowserMarkings(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	reader, cookie := f.testReader("reader")
	_, other := f.testReader("other")
	check(os.MkdirAll(f.file("Proofs"), 0700))
	jpg := strings.TrimPrefix(mediaFile(f, "Proofs/Frame.jpg", taggedPhoto()), "files/")
	raw := strings.TrimPrefix(mediaFile(f, "Proofs/Frame.NEF", []byte("raw")), "files/")
	folder := strings.TrimPrefix(mediaFile(f, "Proofs", nil), "files/")
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='Proofs/Frame.jpg' AND tags LIKE '%night sky%'", f.vid)
	id := f.shareItem(f.vid, reader, directView)
	route := "direct-shares/" + id
	f.call("POST", "direct-shares", object{"ids": []string{jpg}, "recipients": []string{reader}}, 200)
	var single string
	check(f.s.db.QueryRow("SELECT id FROM direct_shares WHERE fid=?", jpg).Scan(&single))
	file := "direct-shares/" + single
	f.call("PUT", file, object{"rights": directView | directUpload}, 403)
	linkID, link := f.shareLink(folder, "")
	f.call("PUT", "shares/"+linkID, object{"permissions": guestRead}, 200)
	f.call("PUT", "photos", object{"volume": f.vid, "ids": []string{jpg}, "flag": "pick", "addTags": []string{"Owner"}}, 200)
	f.cookie = cookie
	list := func(route string) string { return f.call("GET", route+"/browser/list", nil, 200).Body.String() }
	if data := list(file); strings.Contains(data, "Owner") || strings.Contains(data, "Frame.NEF") || strings.Contains(data, jpg) || strings.Contains(data, "Proofs") || !strings.Contains(data, `"CanTag":true`) {
		t.Fatal(data)
	}
	f.call("PUT", file+"/browser/markings", object{"paths": []string{""}, "flag": "reject", "addTags": []string{"Mine"}}, 200)
	f.call("PUT", file+"/browser/markings", object{"paths": []string{"Frame.NEF"}, "flag": "pick"}, 400)
	if f.s.exists("SELECT 1 FROM photo_marks WHERE fid=? AND scope=?", raw, reader) {
		t.Fatal("unshared sibling changed")
	}
	if data := list(route); strings.Contains(data, "Proofs/") || strings.Contains(data, jpg) || !strings.Contains(data, "Mine") || !strings.Contains(data, "Frame.NEF") {
		t.Fatal(data)
	}
	choices := func(base, filters string) photoOptions {
		var options photoOptions
		check(json.Unmarshal(f.call("GET", base+"/browser/list?photoSelect=options"+filters, nil, 200).Body.Bytes(), &options))
		return options
	}
	if options := choices(route, "&hideRaw=1"); options.Tags["Mine"] != 1 || options.Flags["reject"] != 1 || options.Tags["Owner"] != 0 || options.Tags["Night sky"] != 1 {
		t.Fatal(options)
	}
	if options := choices(link, ""); options.Tags["Mine"] != 2 || options.Tags["Night sky"] != 0 || options.Tags["Owner"] != 0 {
		t.Fatal(options)
	}
	f.call("GET", file+"/browser/list?photoSelect=options", nil, 400)
	f.call("GET", route+"/browser/list?photoSelect=flag&value=invalid", nil, 400)
	if data := f.call("GET", link+"/browser/list?photoSelect=tag&value=Night+sky", nil, 200).Body.String(); !strings.Contains(data, `"total":0`) {
		t.Fatal(data)
	}
	f.call("GET", route+"/browser/list?path=../", nil, 400)
	f.call("GET", route+"/browser/thumbnail?path=Frame.jpg", nil, 200)
	f.call("GET", file+"/browser/description", nil, 403)
	f.call("GET", link+"/browser/description", nil, 403)
	f.call("GET", link+"/browser/thumbnail?path=Frame.jpg", nil, 403)
	f.call("GET", link+"/browser/metadata?path=Frame.jpg", nil, 403)
	if data := list(link); strings.Contains(data, "Owner") || !strings.Contains(data, "Mine") || strings.Contains(data, "Embedded") {
		t.Fatal(data)
	}
	f.cookie = other
	if strings.Contains(list(link), "Mine") {
		t.Fatal("private marks visible to another reader")
	}
	f.call("GET", file+"/browser/list", nil, 404)
	f.cookie = admin
	f.call("PUT", "shares/"+linkID, object{"permissions": guestRead | guestReview}, 200)
	f.cookie = cookie
	if !strings.Contains(list(link), "Owner") {
		t.Fatal("review did not use sender markings")
	}
	if options := choices(link, ""); options.Tags["Owner"] != 2 || options.Tags["Mine"] != 0 {
		t.Fatal(options)
	}
	edit := object{"paths": []string{"Frame.jpg"}, "colour": "red"}
	f.call("PUT", link+"/browser/markings", edit, 409)
	edit["review"] = true
	f.call("PUT", link+"/browser/markings", edit, 200)
	f.cookie = admin
	if !strings.Contains(list(link), "red") {
		t.Fatal("review was not saved")
	}
	f.call("PUT", "rules?volume="+f.vid, driveRules{SharePhotoFlags: true}, 200)
	f.cookie = cookie
	if data := list(file); !strings.Contains(data, `"CanFlag":false`) || !strings.Contains(data, `"CanTag":true`) {
		t.Fatal(data)
	}
	change := object{"paths": []string{""}, "sharedFlags": true, "colour": "blue"}
	f.call("PUT", file+"/browser/markings", change, 403)
	f.call("PUT", file+"/browser/markings", object{"paths": []string{""}, "addTags": []string{"Personal"}}, 200)
	f.cookie = admin
	f.call("PUT", "rules?volume="+f.vid, driveRules{Revision: 1, SharePhotoFlags: true, SharePhotoTags: true}, 200)
	f.cookie = cookie
	change["sharedTags"] = true
	change["addTags"] = []string{"Team"}
	f.call("PUT", file+"/browser/markings", change, 403)
	f.cookie = admin
	f.call("PUT", file, object{"rights": directView | directEdit}, 200)
	f.cookie = cookie
	f.call("PUT", file+"/browser/markings", change, 200)
	f.restart()
	if data := list(file); !strings.Contains(data, "blue") || !strings.Contains(data, "Team") || strings.Contains(data, "Personal") {
		t.Fatal(data)
	}
	f.cookie = admin
	f.call("DELETE", file, nil, 200)
	f.cookie = cookie
	f.call("PUT", file+"/browser/markings", change, 404)
}

func TestDirectUploadOnly(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	reader, cookie := f.testReader("reader")
	check(os.MkdirAll(f.file("Inbox/sub"), 0700))
	check(os.WriteFile(f.file("Inbox/secret.txt"), []byte("original"), 0600))
	id := f.shareItem(f.vid, reader, directUpload)
	base := "direct-shares/" + id
	f.call("PUT", base, object{"rights": directUpload | directEdit}, 403)
	f.call("POST", base+"/transfer", object{"action": "request"}, 403)
	f.cookie = cookie
	if data := f.call("GET", base, nil, 200).Body.String(); !strings.Contains(data, `"permissions":4`) {
		t.Fatal(data)
	}
	for _, url := range []string{"/files", "/preview?path=secret.txt", "/download", "/text?path=secret.txt", "/browser/list", "/browser/description", "/browser/text?path=secret.txt"} {
		f.call("GET", base+url, nil, 403)
	}
	f.call("GET", base+"/browser/list?photoSelect=options", nil, 403)
	f.call("PUT", base+"/content?path=secret.txt", []byte("new"), 403)
	f.call("PUT", base+"/content?path=sub&name=test", []byte("new"), 403)
	f.call("POST", base+"/action", object{"op": "mkdir", "to": "sub"}, 200)
	f.call("POST", base+"/action", object{"op": "mkdir", "path": "sub", "to": "dir"}, 403)
	f.call("PUT", base+"/content?name=secret.txt", []byte("first"), 200)
	secret := token()
	call := func(method, suffix string, data any, code int) string {
		req := f.request(method, base+"/uploads"+suffix+"?name=secret.txt", data)
		req.Header.Set("X-Lunaris-Resume", secret)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, req)
		if w.Code != code || strings.Contains(w.Body.String(), "secret.txt") || strings.Contains(w.Body.String(), "Inbox") {
			t.Fatalf("%s %s %d %s", method, suffix, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	manifest := object{"size": 6, "chunk": 2 * mib, "hashes": []string{digest("second")}}
	var start struct{ ID string }
	check(json.Unmarshal([]byte(call("POST", "", manifest, 200)), &start))
	job := "/" + start.ID
	call("PUT", job+"/0", []byte("second"), 200)
	f.restart()
	call("GET", job+"/0", nil, 200)
	f.cookie = admin
	f.call("PUT", base, object{"rights": directView | directEdit}, 200)
	f.cookie = cookie
	call("POST", job+"/finish", nil, 403)
	f.call("PUT", base+"/content?name=another.txt", []byte("more"), 403)
	f.call("POST", base+"/action", object{"op": "mkdir", "to": "new"}, 403)
	f.cookie = admin
	f.call("PUT", base, object{"rights": directUpload}, 200)
	f.cookie = cookie
	call("POST", job+"/finish", nil, 200)
	call("POST", job+"/finish", nil, 200)
	for name, want := range map[string]string{"secret.txt": "original", "secret (1).txt": "first", "secret (2).txt": "second"} {
		data, err := os.ReadFile(f.file("Inbox/" + name))
		check(err)
		if string(data) != want {
			t.Fatal(name, string(data))
		}
	}
}

func TestExistingDirectUploadRights(t *testing.T) {
	f := setup(t)
	reader, _ := f.testReader("reader")
	check(os.MkdirAll(f.file("folder"), 0700))
	id := f.shareItem(f.vid, reader, directView|directEdit)
	run(f.s.db, "DELETE FROM settings WHERE key='direct_upload'")
	f.restart()
	if !f.s.exists("SELECT 1 FROM direct_shares WHERE id=? AND rights=35", id) {
		t.Fatal("old upload access lost")
	}
	f.call("PUT", "direct-shares/"+id, object{"rights": directView | directEdit}, 200)
	f.restart()
	if !f.s.exists("SELECT 1 FROM direct_shares WHERE id=? AND rights=3", id) {
		t.Fatal("upload restored after removal")
	}
}

func TestSharedBrowserSelection(t *testing.T) {
	f := setup(t)
	_, cookie := f.testReader("reader")
	var ids []string
	for _, dir := range []string{"original", "alternate"} {
		check(os.Mkdir(f.file(dir), 0700))
		ids = append(ids, strings.TrimPrefix(mediaFile(f, dir+"/notes.txt", []byte(dir)), "files/"))
	}
	_, route := f.selectionLink(ids, "")
	f.cookie = cookie
	route += "/browser"
	list := func() string { return f.call("GET", route+"/list", nil, 200).Body.String() }
	if data := list(); strings.Contains(data, "original") || strings.Contains(data, "alternate") || strings.Contains(data, ids[0]) || !strings.Contains(data, "notes (2).txt") {
		t.Fatal(data)
	}
	if data := f.call("GET", route+"/text?path=notes%20(2).txt", nil, 200).Body.String(); !strings.Contains(data, "alternate") || !strings.Contains(data, `"editable":false`) {
		t.Fatal(data)
	}
	f.call("GET", route+"/text?path=original/notes.txt", nil, 404)
	f.call("PUT", route+"/markings", object{"paths": []string{"notes (2).txt"}, "addTags": []string{"Selected"}}, 200)
	if data := list(); strings.Count(data, "Selected") != 1 {
		t.Fatal(data)
	}
	if data := f.call("GET", route+"/list?photoSelect=tag&value=selected", nil, 200).Body.String(); !strings.Contains(data, `"Path":"notes (2).txt"`) || !strings.Contains(data, `"total":1`) || strings.Contains(data, "alternate") || strings.Contains(data, ids[1]) {
		t.Fatal(data)
	}
	f.cookie = ""
	f.call("GET", route+"/list", nil, 401)
}

func TestSharedBrowserDownloads(t *testing.T) {
	f := setup(t)
	reader, cookie := f.testReader("reader")
	check(os.Mkdir(f.file("Collection"), 0700))
	for name, body := range map[string]string{"outside.mp3": "private", "Collection/inside.mp3": "track", "Collection/list.m3u": "inside.mp3\n../outside.mp3\n", "Collection/unselected.txt": "another"} {
		check(os.WriteFile(f.file(name), []byte(body), 0600))
	}
	route := "direct-shares/" + f.shareItem(f.vid, reader, directView) + "/browser/"
	fid := strings.TrimPrefix(mediaFile(f, "Collection", nil), "files/")
	id, public := f.shareLink(fid, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestRead}, 200)
	f.cookie = cookie
	archive := "archive?path=inside.mp3&path=list.m3u"
	f.call("GET", public+"/browser/"+archive, nil, 403)
	f.call("GET", public+"/browser/playlist?path=list.m3u", nil, 403)
	if data := f.call("GET", route+"playlist?path=list.m3u", nil, 200).Body.String(); strings.Contains(data, "outside") || strings.Contains(data, "Collection") || !strings.Contains(data, "inside.mp3") || !strings.Contains(data, `"skipped":1`) {
		t.Fatal(data)
	}
	f.call("GET", route+"archive?path=../outside.mp3", nil, 400)
	f.call("HEAD", route+archive, nil, 200)
	data := f.call("GET", route+archive, nil, 200).Body.Bytes()
	files, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	check(err)
	if len(files.File) != 2 || files.File[0].Name != "inside.mp3" || files.File[1].Name != "list.m3u" {
		t.Fatal(files.File)
	}
}
