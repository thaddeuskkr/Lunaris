package server

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
)

func textFile(f *fixture, p, content string) string {
	check(os.WriteFile(f.file(p), []byte(content), 0600))
	var id string
	f.s.tx(func(t *sql.Tx) { id = fileID(t, f.vid, p) })
	return "files/" + id + "/text"
}

func textRead(f *fixture, endpoint string) object {
	var data object
	check(json.Unmarshal(f.call("GET", endpoint, nil, 200).Body.Bytes(), &data))
	return data
}

func textSave(f *fixture, endpoint string, rev any, content string) *httptest.ResponseRecorder {
	r := f.request("PUT", endpoint, []byte(content))
	r.Header.Set("If-Match", `"`+rev.(string)+`"`)
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, r)
	return w
}

func TestText(t *testing.T) {
	f := setup(t)
	p := "README.md"
	content := "\ufeff# Folder\r\nCafé\r\n"
	endpoint := textFile(f, p, content)
	notes := "description?volume=" + f.vid
	got := textRead(f, endpoint)
	description := textRead(f, notes)
	if file := description["item"].(map[string]any); file["Path"] != p || "files/"+file["ID"].(string)+"/text" != endpoint {
		t.Fatal(file)
	}
	if got["editable"] != true || got["text"] != content || description["text"] != content {
		t.Fatal(got)
	}
	f.call("PUT", endpoint, []byte("missing revision"), 428)
	rev := got["revision"]
	for body, status := range map[string]int{"\x00": 415, "\xff": 415, strings.Repeat("x", textLimit+1): 413} {
		if w := textSave(f, endpoint, rev, body); w.Code != status {
			t.Fatal(w.Code)
		}
	}
	st, e := os.Stat(f.file(p))
	check(e)
	check(os.WriteFile(f.file(p), []byte(strings.Replace(content, "Folder", "Edited", 1)), 0600))
	check(os.Chtimes(f.file(p), st.ModTime(), st.ModTime()))
	if w := textSave(f, endpoint, rev, "conflict"); w.Code != 412 {
		t.Fatal(w.Code)
	}
	rev = textRead(f, endpoint)["revision"]
	check(os.Link(f.file(p), f.file("other.md")))
	var wg sync.WaitGroup
	out := make([]*httptest.ResponseRecorder, 2)
	for i := range 2 {
		wg.Go(func() { out[i] = textSave(f, endpoint, rev, "saved") })
	}
	wg.Wait()
	if out[0].Code == 412 {
		out[0], out[1] = out[1], out[0]
	}
	if out[0].Code != 200 || out[1].Code != 412 {
		t.Fatal(out[0].Code, out[0].Body, out[1].Code, out[1].Body)
	}
	var result object
	check(json.Unmarshal(out[0].Body.Bytes(), &result))
	if textRead(f, endpoint)["text"] != "saved" {
		t.Fatal("failed publication")
	}
	if b, e := os.ReadFile(f.file("other.md")); e != nil || string(b) == "saved" {
		t.Fatal("changed linked copy")
	}
	if w := textSave(f, endpoint, result["revision"], ""); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if textRead(f, endpoint)["text"] != "" {
		t.Fatal("failed to save empty file")
	}
	f.restart()
	if textRead(f, endpoint)["text"] != "" {
		t.Fatal("restart")
	}
	entries, e := os.ReadDir(f.dir)
	check(e)
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), stage+"-part-") {
			t.Fatal("leaked stage")
		}
	}
}

func TestTextLimitsAndRights(t *testing.T) {
	f := setup(t)
	body := strings.Repeat("x", textLimit-1) + "🍎"
	log := textFile(f, "debug.log", body)
	data := textRead(f, log)
	if data["editable"] != false || data["truncated"] != true || len(data["text"].(string)) != textLimit-1 {
		t.Fatal("cut invalid UTF-8")
	}
	preview := textRead(f, log+"?preview=1")
	if preview["editable"] != false || preview["truncated"] != true || preview["text"] != body[:256<<10] {
		t.Fatal("wrong text preview")
	}
	check(os.WriteFile(f.file("debug.log"), []byte("rotated"), 0600))
	if updated := textRead(f, log); updated["text"] != "rotated" || updated["editable"] != true {
		t.Fatal("stale text after reload")
	}
	f.call("GET", textFile(f, "doc.txt", "doc\x00"), nil, 415)
	f.call("GET", textFile(f, "data.bin", "text"), nil, 415)
	check(os.Symlink("debug.log", f.file("README.md")))
	notes := "description?volume=" + f.vid
	if textRead(f, notes)["text"] != nil {
		t.Fatal("followed symlink")
	}
	private := textFile(f, "description.txt", "private")
	rev := textRead(f, private)["revision"]
	uid := f.post("admin/user", object{"name": "viewer", "password": "long test secret"})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List | Read | Write}, 200)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Folders: []folderRule{{Principal: uid, Path: "description.txt", Rights: List}}}, 200)
	f.cookie = f.call("POST", "login", object{"name": "viewer", "password": "long test secret"}, 200).Result().Cookies()[0].Value
	if textRead(f, notes)["text"] != nil {
		t.Fatal("restricted folder note")
	}
	f.call("GET", private, nil, 403)
	if got := textRead(f, log); got["editable"] != false {
		t.Fatal("missing delete permission")
	}
	if w := textSave(f, private, rev, "unexpected"); w.Code != 403 {
		t.Fatal(w.Code)
	}
	b, e := os.ReadFile(f.file("description.txt"))
	check(e)
	if !bytes.Equal(b, []byte("private")) {
		t.Fatal("unauthorized edit")
	}
}

func TestTextDetection(t *testing.T) {
	f := setup(t)
	content := "#!/bin/sh\n\techo café\n"
	file := textFile(f, "run", content)
	doc := textRead(f, file+"?preview=1&detect=1")
	if doc["editable"] != false || doc["text"] != content || doc["truncated"] != false {
		t.Fatal(doc)
	}
	if result := textSave(f, file+"?detect=1", doc["revision"], "overwrite"); result.Code != 415 {
		t.Fatal(result.Code)
	}
	for _, body := range []string{"binary\x00", "bad\xff", "\x01\x02\x03", "text\x7f"} {
		f.call("GET", textFile(f, "binary.unknown", body)+"?detect=1", nil, 415)
	}
	large := textFile(f, "notes.data", strings.Repeat("a", (256<<10)-1)+"é")
	if got := textRead(f, large+"?preview=1&detect=1"); got["editable"] != false || got["truncated"] != true || len(got["text"].(string)) != (256<<10)-1 {
		t.Fatal("invalid multibyte boundary")
	}
	if got := textRead(f, large+"?detect=1"); got["editable"] != false || got["truncated"] != false {
		t.Fatal("invalid full read")
	}
}
