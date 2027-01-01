package server

import (
	"archive/zip"
	"bytes"
	"context"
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

	"golang.org/x/crypto/bcrypt"
)

const mib = 1 << 20

func TestMain(m *testing.M) {
	// A test server re-executes the test binary instead of main.go.
	if len(os.Args) >= 2 && os.Args[1] == "raw-preview" {
		if RenderRaw(os.Args[2:]...) != nil {
			os.Exit(1)
		}
		return
	}

	// Each fixture hashes a dummy password, creates an admin and signs in.
	passwordCost = bcrypt.MinCost
	// Avoid probing codecs on every startup. Media tests set their own modes.
	if _, set := os.LookupEnv("LUNARIS_MEDIA_TOOLS"); !set {
		check(os.Setenv("LUNARIS_MEDIA_TOOLS", "0"))
	}
	os.Exit(m.Run())
}

type fixture struct {
	*testing.T
	s                *Server
	dir, vid, cookie string
	origin           string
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
	t.Cleanup(func() {
		if f.s != nil {
			f.s.Close()
		}
	})
	f.call("POST", "setup", object{"token": f.s.SetupToken(), "username": "admin", "password": "a long test secret", "volumes": []rootInput{{"My files", f.dir}}}, 200)
	f.cookie = f.call("POST", "login", object{"name": "admin", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	f.vid = f.s.volumes(user{Admin: true})[0].ID
	return f
}
func (f *fixture) restart() {
	if f.origin == "" {
		f.origin = "http://127.0.0.1:8080"
	}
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
	r := httptest.NewRequest(method, f.origin+"/api/v1/"+path, bytes.NewReader(b))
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

// Startup maintenance can hold the storage lock briefly. Never count
// that response as a successful test of a different conflict.
func (f *fixture) postWhenStorageIdle(path string, in object) *httptest.ResponseRecorder {
	f.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		ctx, disconnect := context.WithCancel(f.T.Context())
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, f.request("POST", path, in).WithContext(ctx))
		disconnect() // An accepted job must outlive the browser request.
		if w.Code != 409 || !strings.Contains(w.Body.String(), "Storage is busy.") {
			return w
		}
		if time.Now().After(deadline) {
			f.Fatalf("POST %s: %s", path, w.Body)
		}
		time.Sleep(10 * time.Millisecond)
	}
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
	f.call("GET", p+"/content", nil, 404)
	if got := f.call("GET", p, nil, 200).Body.String(); !strings.Contains(got, `"missing":[1]`) {
		t.Fatal(got)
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
	if os.SameFile(st, st2) || st2.ModTime().UnixMilli() != m.Mtime {
		t.Fatal("reused upload must be independent and preserve its timestamp")
	}
	check(os.WriteFile(f.file(m.Path), []byte("external change"), 0600))
	if copy, e := os.ReadFile(f.file("nested/film (1).mov")); e != nil || !bytes.Equal(copy, got) {
		t.Fatal("external change affected the reused upload")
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
func TestGrantDuringBackgroundWrite(t *testing.T) {
	f := setup(t)
	group := f.post("admin/group", object{"name": "Staff"})
	// Hold the writer as the indexer would. A grant reads the existing
	// permissions before it writes, so upgrading a deferred snapshot can fail.
	writer, err := f.s.db.Begin()
	check(err)
	defer writer.Rollback()
	run(writer, "UPDATE index_status SET scanned=0 WHERE vid=?", f.vid)
	done := make(chan error, 1)
	time.AfterFunc(100*time.Millisecond, func() { done <- writer.Rollback() })
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": group, "rights": List, "expectedRights": 0}, 200)
	check(<-done)
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": group, "rights": Read, "expectedRights": 0}, 409)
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
	f.call("GET", "uploads/"+id+"?chunk=0", nil, 404)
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
	f.call("GET", "uploads/"+mine+"?chunk=0", nil, 403)
	f.call("PUT", "uploads/"+mine+"/0", b, 403)
	f.call("POST", "uploads/"+mine+"/finish", nil, 403)
	f.call("POST", "uploads", m, 403)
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
func TestParallelUploadVerification(t *testing.T) {
	s := &Server{verifySlots: make(chan struct{}, 3)}
	j := job{Size: 32<<20 + 37, Chunk: 2 << 20}
	f, err := os.CreateTemp(t.TempDir(), "stage")
	check(err)
	defer f.Close()
	check(f.Truncate(j.Size))
	hashes := strings.Repeat(digest(strings.Repeat("\x00", int(j.Chunk))), j.count()-1) + digest(strings.Repeat("\x00", 37))
	verify := func(want ...int) {
		t.Helper()
		if got := s.verifyUpload(t.Context(), j, f, hashes); !slices.Equal(got, want) {
			t.Errorf("bad chunks %v, want %v", got, want)
		}
	}
	verify()
	for _, n := range []int{0, 4, 7, 9, 15} {
		_, err := f.WriteAt([]byte{1}, int64(n)*j.Chunk)
		check(err)
	}
	check(f.Truncate(j.Size - 1))
	// Include errors across worker boundaries and the truncated final chunk.
	var group sync.WaitGroup
	for range 4 {
		group.Go(func() { verify(0, 4, 7, 9, 15, 16) })
	}
	group.Wait()
	if len(s.verifySlots) != 0 {
		t.Fatal("verification kept a worker slot")
	}
	for range cap(s.verifySlots) {
		s.verifySlots <- struct{}{}
	}
	verify(0, 4, 7, 9, 15, 16)
	for range cap(s.verifySlots) {
		<-s.verifySlots
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	defer func() {
		if got := recover(); got != context.Canceled || len(s.verifySlots) != 0 {
			t.Fatalf("cancel returned %v with %d busy workers", got, len(s.verifySlots))
		}
	}()
	s.verifyUpload(ctx, j, f, hashes)
}

func TestIndependentChunkWrites(t *testing.T) {
	f := setup(t)
	// The first hex digit used to select the lock for the entire network
	// read. Find two real uploads that would share that lock.
	seen := map[byte]string{}
	var slow, fast string
	for i := 0; ; i++ {
		id := f.post("uploads", f.upload(fmt.Sprintf("photo-%d.jpg", i), []byte("ab")))
		if prior := seen[id[0]]; prior != "" {
			slow, fast = prior, id
			break
		}
		seen[id[0]] = id
	}
	rd, wr := io.Pipe()
	r := f.request("PUT", "uploads/"+slow+"/0", nil)
	r.Body, r.ContentLength = rd, 2
	var wg sync.WaitGroup
	defer wg.Wait()
	defer wr.Close()
	wg.Go(func() {
		defer rd.Close()
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Errorf("slow upload: %d %s", w.Code, w.Body)
		}
	})
	_, err := wr.Write([]byte("a"))
	check(err)
	status := func(id string, writing, confirmed bool) {
		t.Helper()
		var result struct {
			Writing, Confirmed bool
			Version            int64
		}
		check(json.Unmarshal(f.call("GET", "uploads/"+id+"?chunk=0", nil, 200).Body.Bytes(), &result))
		if result.Writing != writing || result.Confirmed != confirmed || result.Version != f.s.status(f.s.load(id))["version"] {
			t.Errorf("unexpected chunk status: %+v", result)
		}
	}
	status(slow, true, false)
	status(fast, false, false)
	f.call("GET", "uploads/"+slow+"?chunk=1", nil, 400)
	done := make(chan struct{})
	wg.Go(func() {
		defer close(done)
		f.call("PUT", "uploads/"+fast+"/0", []byte("ab"), 200)
	})
	select {
	case <-done:
		status(fast, false, true)
	case <-time.After(2 * time.Second):
		t.Error("another upload blocked an independent chunk")
	}
	_, err = wr.Write([]byte("b"))
	check(err)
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

func TestStrictRequestBodies(t *testing.T) {
	f := setup(t)
	payload, err := json.Marshal(f.upload("extra.txt", []byte("hello")))
	check(err)
	f.call("POST", "uploads", append(payload, []byte(" {}")...), 400)
	op, err := json.Marshal(f.op("mkdir", "too-big"))
	check(err)
	f.call("POST", "files", append(op, bytes.Repeat([]byte(" "), mib+1-len(op))...), 400)
	if len(f.s.rows("SELECT id FROM uploads")) != 0 {
		t.Fatal("invalid manifest reserved space")
	}
	if _, err := os.Stat(f.file("too-big")); !os.IsNotExist(err) {
		t.Fatal("oversized body applied")
	}
}

func TestListingIDs(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("shoot"), 0700))
	for _, name := range []string{"1.jpg", "1.nef", "2.jpg"} {
		check(os.WriteFile(f.file("shoot/"+name), nil, 0600))
	}
	type page struct {
		FolderID string
		Items    []item
	}
	list := func() page {
		var result page
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=shoot", nil, 200).Body.Bytes(), &result))
		return result
	}
	first := list()
	if first.FolderID == "" || len(first.Items) != 3 || first.Items[0].ID == "" || first.Items[1].ID == "" || first.Items[0].Photo.Pair.ID != first.Items[1].ID {
		t.Fatal("missing folder or paired photo IDs")
	}
	f.call("PUT", "favourites", object{"ids": []string{first.Items[1].ID}}, 200)
	// A repeat visit should not attempt even an ignored insert.
	run(f.s.db, "CREATE TRIGGER reject_duplicate BEFORE INSERT ON files WHEN EXISTS(SELECT 1 FROM files WHERE vid=NEW.vid AND path=NEW.path) BEGIN SELECT RAISE(ABORT,'redundant insert'); END")
	for _, add := range []bool{false, true} {
		if add {
			check(os.WriteFile(f.file("shoot/3.jpg"), nil, 0600))
		}
		got := list()
		if got.FolderID != first.FolderID || got.Items[0].ID != first.Items[0].ID || got.Items[1].ID != first.Items[1].ID || !got.Items[1].Favourite || got.Items[0].Favourite || got.Items[1].Photo.Pair.ID != got.Items[0].ID || (add && (len(got.Items) != 4 || got.Items[3].ID == "")) {
			t.Fatal("unstable IDs or favourites", got)
		}
	}
}

func TestSelectPageTies(t *testing.T) {
	// Each equal-size group spans a page. The path must break ties for
	// names that fold to the same value, including across the cursor.
	items := make([]item, 3*pageSize+1)
	for i := range items {
		name := fmt.Sprintf("File-%02d", i%10)
		if i/10%2 == 0 {
			name = strings.ToUpper(name)
		}
		items[i] = item{Name: name, Path: fmt.Sprintf("%d/%s", i, name), Size: int64(i % 2)}
	}
	walk := func(visit func(item)) {
		for _, it := range items {
			visit(it)
		}
	}
	want := slices.Clone(items)
	slices.SortFunc(want, func(a, b item) int {
		if a.Size != b.Size {
			return int(a.Size - b.Size)
		}
		if c := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); c != 0 {
			return c
		}
		return strings.Compare(a.Path, b.Path)
	})
	for _, desc := range []string{"0", "1"} {
		if desc == "1" {
			slices.Reverse(want)
		}
		cursor := ""
		for start := 0; start < len(want); start += pageSize {
			r := httptest.NewRequest("GET", "/files?sort=size&desc="+desc+"&cursor="+cursor, nil)
			page, total, next := volume{}.selectPage(r, false, nil, walk)
			end := min(start+pageSize, len(want))
			if total != len(want) || (next == "") != (end == total) ||
				!slices.EqualFunc(page, want[start:end], func(a, b item) bool { return a.Path == b.Path }) {
				t.Fatalf("incorrect page at %d, desc=%s", start, desc)
			}
			cursor = next
		}
	}
}

func BenchmarkSelectPage(b *testing.B) {
	entries := make([]item, 20000)
	for i := range entries {
		name := fmt.Sprintf("DSC_%05d.JPG", len(entries)-i)
		entries[i] = item{Name: name, Path: name}
	}
	r := httptest.NewRequest("GET", "/files", nil)
	walk := func(visit func(item)) {
		for _, entry := range entries {
			visit(entry)
		}
	}
	b.ReportAllocs()
	for b.Loop() {
		volume{}.selectPage(r, false, nil, walk)
	}
}
