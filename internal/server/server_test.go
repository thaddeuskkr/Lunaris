package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

const mib = 1 << 20

type fixture struct {
	*testing.T
	s                *Server
	dir, vid, cookie string
}

func setup(t *testing.T) *fixture {
	t.Helper()
	root := t.TempDir()
	f := &fixture{T: t, dir: filepath.Join(root, "storage")}
	check(os.Mkdir(f.dir, 0700))
	t.Setenv("LUNARIS_DATA_DIR", filepath.Join(root, "db"))
	t.Setenv("LUNARIS_STORAGE_BASE", "")
	t.Setenv("LUNARIS_LISTEN", "")
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	f.restart()
	t.Cleanup(func() { f.s.Close() })
	f.call("POST", "setup", object{"token": f.s.SetupToken(), "username": "admin", "password": "a long test secret", "volumes": []rootInput{{"My files", f.dir}}}, 200)
	f.cookie = f.call("POST", "login", object{"name": "admin", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	settings := *f.s.settings.Load()
	settings.Deduplicate = true
	f.call("PUT", "admin/settings", settings, 200)
	f.vid = f.s.volumes(user{Admin: true})[0].ID
	return f
}
func (f *fixture) restart() {
	if f.s != nil {
		f.s.Close()
	}
	var e error
	f.s, e = New(fstest.MapFS{})
	check(e)
}
func (f *fixture) request(method, path string, body any) *http.Request {
	var b []byte
	if data, ok := body.([]byte); ok {
		b = data
	} else if body != nil {
		b, _ = json.Marshal(body)
	}
	r := httptest.NewRequest(method, "/api/v1/"+path, bytes.NewReader(b))
	r.Header.Set("X-Lunaris", "1")
	r.AddCookie(&http.Cookie{Name: "lunaris", Value: f.cookie})
	return r
}
func (f *fixture) call(method, path string, body any, want int) *httptest.ResponseRecorder {
	f.Helper()
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, f.request(method, path, body))
	if w.Code != want {
		f.Errorf("%s %s: expected %d got %d: %.200s", method, path, want, w.Code, w.Body.String())
	}
	return w
}
func (f *fixture) post(p string, v any) string {
	f.Helper()
	var res struct{ ID string }
	check(json.Unmarshal(f.call("POST", p, v, 200).Body.Bytes(), &res))
	return res.ID
}
func (f *fixture) upload(path string, parts ...[]byte) manifest {
	m := manifest{Volume: f.vid, Path: path, Mtime: 1700000000123, Chunk: mib, Policy: "rename"}
	for _, b := range parts {
		m.Size += int64(len(b))
		m.Hashes = append(m.Hashes, digest(string(b)))
	}
	return m
}
func (f *fixture) file(p string) string { return filepath.Join(f.dir, p) }
func (f *fixture) op(op string, paths ...string) operation {
	return operation{Op: op, Volume: f.vid, Paths: paths}
}
func TestRecoveryAndIntegrity(t *testing.T) {
	f := setup(t)
	a, b, c := bytes.Repeat([]byte{3}, mib), bytes.Repeat([]byte{4}, mib), []byte("end")
	m := f.upload("nested/film.mov", a, b, c)
	id := f.post("uploads", m)
	p := "uploads/" + id
	wrong := f.upload(m.Path, b, a, c)
	f.call("POST", "uploads?resume="+id, wrong, 409)
	f.call("PUT", p+"/0", b, 422)
	f.call("PUT", p+"/0", a[:200], 422)
	f.call("PUT", p+"/0", a, 200)
	f.call("PUT", p+"/2", c, 200)
	if got := f.call("GET", p+"/content", nil, 200).Body.Bytes(); !bytes.Equal(got, a) {
		t.Fatal("unverified bytes exposed")
	}
	f.restart()
	if f.post("uploads", m) != id {
		t.Fatal("lost upload state")
	}
	f.call("PUT", p+"/1", b, 200)
	part, e := os.OpenFile(f.file(f.s.load(id).part()), os.O_WRONLY, 0)
	check(e)
	_, e = part.WriteAt(c, 55)
	check(e)
	part.Close()
	if got := f.call("POST", p+"/finish", nil, 200).Body.String(); !strings.Contains(got, `"missing":[0]`) {
		t.Fatal(got)
	}
	f.call("PUT", p+"/0", a, 200)
	f.call("POST", p+"/finish", nil, 200)
	f.call("POST", p+"/finish", nil, 200)
	got, e := os.ReadFile(f.file(m.Path))
	check(e)
	if !bytes.Equal(got, bytes.Join([][]byte{a, b, c}, nil)) {
		t.Fatal("file mismatch")
	}
	st, e := os.Stat(f.file(m.Path))
	check(e)
	if st.ModTime().UnixMilli() != m.Mtime {
		t.Fatal("mtime lost")
	}
	dup := f.post("uploads", m)
	if got := f.call("GET", "uploads/"+dup, nil, 200).Body.String(); !strings.Contains(got, `"missing":[]`) {
		t.Fatal(got)
	}
	f.call("POST", "uploads/"+dup+"/finish", nil, 200)
	st2, e := os.Stat(f.file("nested/film (1).mov"))
	check(e)
	if !os.SameFile(st, st2) {
		t.Fatal("no deduplication")
	}
	f.call("DELETE", "uploads/"+dup, nil, 200)
	if _, e := os.Stat(f.file(m.Path)); e != nil {
		t.Fatal("undo removed source")
	}
	m.Policy = "fail"
	f.call("POST", "uploads", m, 409)
	m.Policy = "replace"
	m.Hashes = []string{digest("end")}
	m.Size = 3
	id = f.post("uploads", m)
	f.call("PUT", "uploads/"+id+"/0", c, 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	got, e = os.ReadFile(f.file(m.Path))
	check(e)
	if string(got) != "end" {
		t.Fatal("replace")
	}
	check(os.WriteFile(f.file(m.Path), []byte("a new edit"), 0600))
	f.call("DELETE", "uploads/"+id, nil, 409)
}
func TestAuthorization(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	gid := f.post("admin/group", object{"name": "Editors"})
	uid := f.post("admin/user", object{"name": "test", "password": "test password 456", "groups": []string{gid}})
	grant := func(principal string, rights int) {
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": principal, "rights": rights}, 200)
	}
	grant(gid, List)
	grant(uid, Write)
	b := []byte("private")
	m := f.upload("secret", b)
	id := f.post("uploads", m)
	f.call("PUT", "uploads/"+id+"/0", b, 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	f.call("POST", "login", object{"name": "test", "password": "bad"}, 401)
	cookie := f.call("POST", "login", object{"name": "test", "password": "test password 456"}, 200).Result().Cookies()[0]
	if !cookie.HttpOnly || cookie.MaxAge <= 0 {
		t.Fatal("invalid session flags")
	}
	f.cookie = cookie.Value
	f.call("GET", "admin", nil, 403)
	f.call("GET", "uploads/"+id, nil, 404)
	f.call("DELETE", "uploads/"+id, nil, 404)
	f.call("POST", "files", f.op("delete", "secret"), 403)
	f.call("POST", "archive", f.op("", "secret"), 403)
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	f.call("GET", "files/"+page.Items[0].ID, nil, 403)
	f.cookie = admin
	grant(uid, Read|Write)
	f.cookie = cookie.Value
	m.Path = "copy"
	mine := f.post("uploads", m)
	if !strings.Contains(f.call("GET", "uploads/"+mine, nil, 200).Body.String(), `"missing":[0]`) {
		t.Fatal("cross-user dedup")
	}
	f.cookie = admin
	grant(uid, Read)
	f.cookie = cookie.Value
	f.call("PUT", "uploads/"+mine+"/0", b, 403)
	f.call("GET", "files/"+page.Items[0].ID, nil, 200)
	f.cookie = admin
	f.call("POST", "admin/revoke", object{"id": uid}, 200)
	f.cookie = cookie.Value
	f.call("GET", "uploads", nil, 401)
	f.cookie = admin
	for _, name := range []string{"../db", "a/../b", "/etc", ".lunaris-part-x", "a\\b", "bad//child"} {
		f.call("POST", "files", f.op("mkdir", name), 400)
	}
	check(os.Symlink(filepath.Dir(f.dir), f.file("escape")))
	f.call("POST", "files", f.op("mkdir", "escape/test"), 403)
	f.call("GET", "files?volume="+f.vid+"&path=escape", nil, 403)
	r := f.request("POST", "files", f.op("create", "other"))
	r.Header.Del("X-Lunaris")
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("CSRF")
	}
}
func TestLargeOffsetsAndParallel(t *testing.T) {
	f := setup(t)
	const huge = int64(5) << 30
	block := bytes.Repeat([]byte{42}, mib)
	m := f.upload("huge", block)
	m.Size = huge + mib
	m.Hashes = slices.Repeat(m.Hashes, int(m.Size/mib))
	id := f.post("uploads", m)
	var wg sync.WaitGroup
	for _, n := range []int{0, 1, 2, 3, 1, 2, 5120} {
		wg.Go(func() { f.call("PUT", fmt.Sprintf("uploads/%s/%d", id, n), block, 200) })
	}
	wg.Wait()
	part := f.s.load(id).part()
	st, e := os.Stat(f.file(part))
	check(e)
	if st.Size() != m.Size {
		t.Fatal("incorrect 64-bit size")
	}
	f.call("DELETE", "uploads/"+id, nil, 200)
	file, e := os.Create(f.file("large"))
	check(e)
	_, e = file.WriteAt(block, huge)
	check(e)
	file.Close()
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	r := f.request("GET", "files/"+page.Items[0].ID, nil)
	r.Header.Set("Range", fmt.Sprintf("bytes=%d-", huge))
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, r)
	if w.Code != 206 || !bytes.Equal(w.Body.Bytes(), block) {
		t.Fatal("range mismatch")
	}
	t.Logf("verified parallel writes and range read at %d bytes", huge)
}
func TestPartialCopyResult(t *testing.T) {
	f := setup(t)
	f.call("POST", "files", f.op("mkdir", "proofs"), 200)
	f.call("POST", "files", f.op("create", "a", "b", "c", "proofs/b"), 200)
	op := f.op("copy", "a", "b", "c")
	op.To = "proofs"
	if got := f.call("POST", "files", op, 409).Header().Get("X-Lunaris-Failed-Index"); got != "1" {
		t.Fatalf("copy error index %q", got)
	}
	check(os.Remove(f.file("proofs/b")))
	op.Paths = op.Paths[1:]
	if got := f.call("POST", "files", op, 200).Header().Get("X-Lunaris-Failed-Index"); got != "" {
		t.Fatalf("index on success %q", got)
	}
	for _, name := range []string{"a", "b", "c"} {
		_, err := os.Stat(f.file("proofs/" + name))
		check(err)
	}
}

func TestFileLifecycleAndQuota(t *testing.T) {
	f := setup(t)
	f.call("POST", "files", f.op("mkdir", "one", "two"), 200)
	check(os.WriteFile(f.file("one/a.txt"), []byte("hello"), 0600))
	folders := func() []item {
		var p struct{ Items []item }
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&dirs=1", nil, 200).Body.Bytes(), &p))
		return p.Items
	}
	if rows := folders(); len(rows) != 2 || rows[0].HasSubfolders || rows[1].HasSubfolders {
		t.Fatalf("empty and files-only folders should be leaves: %+v", rows)
	}
	check(os.Mkdir(f.file("two/.Lunaris-reserved"), 0700))
	check(os.Symlink("../one", f.file("two/link")))
	if folders()[1].HasSubfolders {
		t.Fatal("reserved folders and symlinks should not enable expansion")
	}
	check(os.Remove(f.file("two/link")))
	check(os.Remove(f.file("two/.Lunaris-reserved")))
	find := func() item {
		var p struct{ Items []item }
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&q=a.txt", nil, 200).Body.Bytes(), &p))
		return p.Items[0]
	}
	a := find()
	op := f.op("move", "one")
	op.To = "two"
	f.call("POST", "files", op, 200)
	if rows := folders(); len(rows) != 1 || rows[0].Path != "two" || !rows[0].HasSubfolders {
		t.Fatalf("expected parent folder after move: %+v", rows)
	}
	if strings.Contains(f.call("GET", "files?volume="+f.vid, nil, 200).Body.String(), "HasSubfolders") {
		t.Fatal("ordinary file listings should omit sidebar metadata")
	}
	if find().ID != a.ID {
		t.Fatal("ID changed on move")
	}
	op = f.op("copy", "two/one")
	f.call("POST", "files", op, 200)
	f.call("POST", "files", f.op("delete", "one"), 200)
	w := f.call("POST", "archive", f.op("", "two"), 200)
	zr, e := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	check(e)
	z, e := zr.Open("two/one/a.txt")
	check(e)
	got, e := io.ReadAll(z)
	check(e)
	z.Close()
	if string(got) != "hello" {
		t.Fatal("zip")
	}
	run(f.s.db, "UPDATE volumes SET quota=10")
	m := f.upload("new", []byte("12345"))
	m.TTL = 1
	id := f.post("uploads", m)
	f.call("POST", "uploads", f.upload("other", []byte("1")), 413)
	f.call("PUT", "uploads/"+id+"/0", []byte("12345"), 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	run(f.s.db, "UPDATE uploads SET finished=?", time.Now().Unix()-5)
	f.s.sweep()
	if _, e := os.Stat(f.file("new")); !os.IsNotExist(e) {
		t.Fatal("expiry")
	}
	for n := range 480 {
		check(os.WriteFile(f.file(fmt.Sprintf("%03d", n)), nil, 0600))
	}
	cursor := ""
	seen := map[string]bool{}
	for {
		var p struct {
			Items  []item
			Cursor string
		}
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&cursor="+url.QueryEscape(cursor), nil, 200).Body.Bytes(), &p))
		for _, it := range p.Items {
			if seen[it.Path] {
				t.Fatal("duplicate cursor entry")
			}
			seen[it.Path] = true
		}
		cursor = p.Cursor
		if cursor == "" {
			break
		}
	}
	if len(seen) != 481 {
		t.Fatal(len(seen))
	}
}
func TestGroupSync(t *testing.T) {
	f := setup(t)
	c := *f.s.settings.Load()
	o := &c.OIDC
	o.Issuer = "https://issuer.example"
	o.Admin = []string{"admin"}
	o.Allowed = []string{"allowed"}
	f.s.settings.Store(&c)
	id := f.s.syncIdentity("123", oidcProfile{Name: "admin"}, []string{"allowed", "admin"})
	if f.s.rows("SELECT * FROM users WHERE id=?", id)[0]["admin"] != int64(1) {
		t.Fatal("mapping")
	}
	if f.s.syncIdentity("123", oidcProfile{Name: "new name"}, []string{"allowed"}) != id || len(f.s.rows("SELECT * FROM members WHERE uid=?", id)) != 1 {
		t.Fatal("sync")
	}
	defer func() {
		if e, ok := recover().(fault); !ok || e.Code != 403 {
			t.Fatal("allowed group bypass")
		}
	}()
	f.s.syncIdentity("123", oidcProfile{Name: "admin"}, nil)
}
