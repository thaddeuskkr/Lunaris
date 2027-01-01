package server

import (
	"encoding/xml"
	"io"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

const davExclusive = `<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope>
<D:locktype><D:write/></D:locktype><D:owner><D:href>https://example.org/a?x=1&amp;y=2</D:href></D:owner></D:lockinfo>`

func (f *fixture) dav(secret, method, path, data string, want int, headers ...string) *httptest.ResponseRecorder {
	f.Helper()
	req := httptest.NewRequest(method, "https://files.example"+path, strings.NewReader(data))
	req.SetBasicAuth("lunaris", secret)
	for i := 0; i < len(headers); i += 2 {
		req.Header.Add(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, req)
	if w.Code != want {
		f.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, want, w.Body)
	}
	return w
}

func TestWebDAVLocks(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	a, b, ro := f.mountPassword(false).Password, f.mountPassword(false).Password, f.mountPassword(true).Password
	base := "/" + f.vid + "/"
	file := base + "notes%20%26%20plans"
	h := f.dav(a, "OPTIONS", "/", "", 200).Header()
	if h.Get("DAV") != "1, 2" || !strings.Contains(h.Get("Allow"), "LOCK, UNLOCK") {
		t.Fatal(h)
	}
	if h := f.dav(ro, "OPTIONS", base, "", 200).Header(); h.Get("DAV") != "1" || strings.Contains(h.Get("Allow"), "LOCK") {
		t.Fatal(h)
	}
	f.dav(ro, "LOCK", file, davExclusive, 403)
	f.dav(a, "LOCK", base, davExclusive, 403)
	f.dav(a, "LOCK", base+"missing/file", davExclusive, 409)
	f.dav(a, "LOCK", file, strings.ReplaceAll(davExclusive, "exclusive", "shared"), 400)
	f.dav(a, "LOCK", file, davExclusive, 400, "Depth", "1")
	f.dav(a, "LOCK", file, davExclusive, 400, "Timeout", "Second-0")
	f.dav(a, "LOCK", file, strings.Repeat("x", 65537), 400)
	f.dav(a, "LOCK", file, "", 400)
	f.dav(a, "GET", file, "", 404)
	etag := f.dav(a, "PUT", file, "before", 201).Header().Get("ETag")
	f.dav(a, "LOCK", file, davExclusive, 412, "If-Match", `"wrong"`)
	res := f.dav(a, "LOCK", file, davExclusive, 200, "Depth", "0", "Timeout", "Second-600, Infinite", "If-Match", etag)
	token := res.Header().Get("Lock-Token")
	var prop davDiscovery
	check(xml.Unmarshal(res.Body.Bytes(), &prop))
	l := prop.Active
	if !strings.HasPrefix(token, "<opaquelocktoken:") || l == nil || l.Token == nil || "<"+l.Token.Href+">" != token ||
		l.Depth != "0" || l.Timeout != "Second-600" || l.Root.Href != base+"notes%20&%20plans" || l.Owner == nil || l.Owner.Href != "https://example.org/a?x=1&y=2" {
		t.Fatal(res.Header(), res.Body)
	}
	cond := "(" + token + ")"
	info := f.dav(a, "PROPFIND", file, `<propfind xmlns="DAV:"><prop><supportedlock/><lockdiscovery/></prop></propfind>`, 207).Body.String()
	for _, want := range []string{"<lockentry>", "<exclusive>", "<write>", "<activelock>", l.Token.Href, "x=1&amp;y=2"} {
		if !strings.Contains(info, want) {
			t.Fatalf("missing %q in %s", want, info)
		}
	}
	info = f.dav(b, "PROPFIND", base, "", 207, "Depth", "1").Body.String()
	if !strings.Contains(info, "<activelock>") || strings.Contains(info, l.Token.Href) || strings.Contains(info, "example.org") {
		t.Fatal(info)
	}
	info = f.dav(a, "PROPFIND", file, `<propfind xmlns="DAV:"><propname/></propfind>`, 207).Body.String()
	if strings.Contains(info, "activelock") || !strings.Contains(info, "lockdiscovery") {
		t.Fatal(info)
	}

	f.dav(a, "LOCK", file, davExclusive, 423)
	f.dav(b, "LOCK", file, davExclusive, 423)
	f.dav(b, "PUT", file, "x", 423)
	f.dav(a, "PUT", file, "x", 423)
	f.dav(b, "PUT", file, "x", 412, "If", cond)
	f.dav(b, "UNLOCK", file, "", 403, "Lock-Token", token)
	f.dav(a, "UNLOCK", file, "", 409, "Lock-Token", "<opaquelocktoken:other>")
	f.dav(a, "UNLOCK", file, "", 400)
	f.dav(a, "PUT", file, "x", 412, "If", "(Not "+token+")")
	f.dav(a, "PUT", file, "x", 423, "If", "(Not <DAV:no-lock>)")
	f.dav(a, "PUT", file, "x", 412, "If", "("+token+` ["wrong"])`)
	f.dav(a, "PUT", file, "x", 412, "If", "<"+base+"other> "+cond)
	f.dav(a, "PUT", file, "x", 400, "If", "<https://elsewhere.example"+file+"> "+cond)
	f.dav(a, "PUT", file, "x", 400, "If", cond, "If", cond)
	f.dav(a, "PUT", file, "x", 400, "If", cond+" trailing")
	f.dav(a, "PUT", file, "x", 412, "If", cond, "If-None-Match", "*")
	if got := f.dav(b, "GET", file, "", 200).Body.String(); got != "before" {
		t.Fatal(got)
	}
	f.dav(a, "LOCK", file, "", 412, "If", "(<invalid>)")
	refreshed := f.dav(a, "LOCK", file, "", 200, "If", cond, "Timeout", "Infinite")
	if refreshed.Header().Get("Timeout") != "Second-3600" || refreshed.Header().Get("Lock-Token") != "" || !strings.Contains(refreshed.Body.String(), l.Token.Href) {
		t.Fatal(refreshed.Header(), refreshed.Body)
	}
	f.dav(a, "PUT", file, "edit", 204, "If", "<https://files.example"+file+"> (<wrong>) ("+token+" ["+etag+"])")
	f.dav(a, "PUT", file, "another edit", 204, "If", cond)
	f.dav(a, "UNLOCK", file, "", 204, "Lock-Token", token)
	f.dav(a, "PUT", file, "stale", 412, "If", cond)
	f.dav(b, "PUT", file, "next writer", 204)
}

func TestWebDAVLockMutations(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	a, b := f.mountPassword(false).Password, f.mountPassword(false).Password
	base := "/" + f.vid + "/"
	dir, file, tmp := base+"work", base+"work/file", base+"temporary"
	f.dav(a, "MKCOL", dir, "", 201)
	f.dav(a, "LOCK", dir, davExclusive, 403)
	token := f.dav(a, "LOCK", file, davExclusive, 201).Header().Get("Lock-Token")
	if f.dav(b, "GET", file, "", 200).Body.Len() != 0 {
		t.Fatal("new LOCK did not create an empty file")
	}
	f.dav(a, "PUT", file, "old", 204, "If", "("+token+")")
	f.dav(b, "DELETE", dir, "", 423)
	f.dav(b, "MOVE", dir, "", 423, "Destination", base+"renamed")
	f.dav(b, "COPY", file, "", 201, "Destination", base+"snapshot")
	f.dav(b, "DELETE", file, "", 423)
	f.dav(b, "PUT", tmp, "new", 201)
	f.dav(b, "MOVE", tmp, "", 423, "Destination", file, "Overwrite", "T")
	f.dav(b, "COPY", tmp, "", 423, "Destination", file)
	f.dav(a, "UNLOCK", tmp, "", 409, "Lock-Token", token)
	condition := "<" + file + "> (" + token + ")"
	f.dav(a, "MOVE", tmp, "", 412, "Destination", file, "If", condition, "Overwrite", "F", "User-Agent", "WebDAVFS/3.0.0")
	f.dav(a, "MOVE", tmp, "", 204, "Destination", file, "If", condition, "User-Agent", "WebDAVFS/3.0.0")
	if !f.s.exists("SELECT 1 FROM retained WHERE vid=? AND path='work/file' AND kind='version' AND size=3 AND state='stored'", f.vid) {
		t.Fatal("save by rename did not retain the previous version")
	}
	if got := f.dav(b, "GET", file, "", 200).Body.String(); got != "new" {
		t.Fatal(got)
	}
	f.dav(b, "PUT", file, "bad", 423)
	f.dav(a, "MOVE", file, "", 201, "Destination", tmp, "If", "("+token+")")
	f.dav(b, "PUT", tmp, "unlocked", 204)
	f.dav(b, "PUT", file, "recreated", 201)
	second := f.dav(b, "LOCK", file, davExclusive, 200).Header().Get("Lock-Token")
	f.dav(b, "DELETE", dir, "", 204, "If", "<"+file+"> ("+second+")")
	f.dav(a, "MKCOL", dir, "", 201)
	f.dav(a, "PUT", file, "new", 201)
}

func TestWebDAVLockLifetime(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	d := f.mountPassword(false)
	a, b := d.Password, f.mountPassword(false).Password
	file := "/" + f.vid + "/file"
	f.dav(a, "PUT", file, "original", 201)
	// Pause after admission. A later lock must also protect the final rename.
	r, w := io.Pipe()
	defer r.Close()
	defer w.Close()
	req := httptest.NewRequest("PUT", "https://files.example"+file, r)
	req.SetBasicAuth("lunaris", b)
	req.ContentLength = 3
	res := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer r.Close()
		f.s.ServeHTTP(res, req)
	}()
	_, err := io.WriteString(w, "bad")
	check(err)
	token := f.dav(a, "LOCK", file, davExclusive, 200, "Timeout", "Second-1").Header().Get("Lock-Token")
	check(w.Close())
	<-done
	if res.Code != 423 || string(checked(os.ReadFile(f.file("file")))) != "original" || f.s.exists("SELECT 1 FROM uploads WHERE state='guest'") {
		t.Fatal(res.Code, res.Body)
	}
	f.s.mu.Lock()
	key := davKey(f.vid, "file")
	l := f.s.protocols.locks[key]
	l.until = time.Now().Add(-time.Second)
	f.s.setDAVLock(key, l)
	f.s.mu.Unlock()
	f.dav(a, "LOCK", file, "", 412, "If", "("+token+")")
	f.dav(a, "LOCK", file, davExclusive, 200)
	f.call("DELETE", "devices/"+d.ID, nil, 200)
	f.dav(a, "LOCK", file, davExclusive, 401)
	token = f.dav(b, "LOCK", file, davExclusive, 200).Header().Get("Lock-Token")
	f.restart()
	f.dav(b, "PUT", file, "unconditional", 423)
	f.dav(b, "PUT", file, "after restart", 204, "If", "("+token+")")
	f.dav(b, "UNLOCK", file, "", 204, "Lock-Token", token)
	f.restart()
	f.dav(b, "PUT", file, "after unlock", 204)
}

func TestWebDAVRestart(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	device := f.mountPassword(false)
	a, b := device.Password, f.mountPassword(false).Password
	base := "/" + f.vid + "/"
	file := base + "work%20notes.txt"
	endpoint := textFile(f, "work notes.txt", "protected")
	rev := textRead(f, endpoint)["revision"]
	lock := f.dav(a, "LOCK", file, davExclusive, 200, "Depth", "0", "Timeout", "Second-300").Header().Get("Lock-Token")
	deadline := func() int64 {
		var expires int64
		check(f.s.db.QueryRow("SELECT expires FROM webdav_locks WHERE device=?", device.ID).Scan(&expires))
		return expires
	}
	until := deadline()
	f.restart()
	if deadline() != until || textSave(f, endpoint, rev, "other").Code != 423 {
		t.Fatal("restart changed the deadline or dropped the lock")
	}
	f.dav(b, "PUT", file, "other", 423)
	f.dav(b, "UNLOCK", file, "", 403, "Lock-Token", lock)
	discovery := f.dav(a, "PROPFIND", file, "", 207).Body.String()
	if !strings.Contains(discovery, strings.Trim(lock, "<>")) || !strings.Contains(discovery, file) ||
		!strings.Contains(discovery, "example.org") || !strings.Contains(discovery, "<depth>0</depth>") {
		t.Fatal(discovery)
	}
	f.dav(a, "LOCK", file, "", 200, "If", "("+lock+")", "Timeout", "Second-900")
	renewed := deadline()
	if renewed <= until {
		t.Fatal("refresh did not extend the lock")
	}
	t.Setenv("LUNARIS_WEBDAV", "")
	f.restart()
	f.call("POST", "files", f.op("delete", "work notes.txt"), 423)
	t.Setenv("LUNARIS_WEBDAV", "1")
	f.restart()
	if deadline() != renewed {
		t.Fatal("lost refresh")
	}
	f.dav(a, "MOVE", file, "", 201, "Destination", base+"done.txt", "If", "("+lock+")")
	if f.s.exists("SELECT 1 FROM webdav_locks") {
		t.Fatal("move left a persistent source lock")
	}
	f.dav(a, "LOCK", file, davExclusive, 201)
	run(f.s.db, "UPDATE webdav_locks SET expires=?", time.Now().Add(-time.Second).UnixMilli())
	f.restart()
	if f.s.exists("SELECT 1 FROM webdav_locks") {
		t.Fatal("restored an expired lock")
	}
	f.dav(b, "PUT", file, "unlocked", 204)
	f.dav(a, "LOCK", file, davExclusive, 200)
	f.call("DELETE", "devices/"+device.ID, nil, 200)
	if f.s.exists("SELECT 1 FROM webdav_locks") {
		t.Fatal("revoked app password retained its locks")
	}
	short := f.mountPassword(false)
	expires := now() + 120
	run(f.s.db, "UPDATE app_passwords SET expires=? WHERE id=?", expires, short.ID)
	f.dav(short.Password, "LOCK", file, davExclusive, 200)
	if !f.s.exists("SELECT 1 FROM webdav_locks WHERE device=? AND expires=?", short.ID, expires*1000) {
		t.Fatal("lock outlives its app password")
	}
}
