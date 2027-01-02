package server

import (
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWebDAVFinderCopy(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	a, b, ro := f.mountPassword(false).Password, f.mountPassword(false).Password, f.mountPassword(true).Password
	base := "/Shared%20storage/Copy/"
	metadata := base + ".DS_Store"
	finder := func(pass, method, path, body string, want int, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		return f.dav(pass, method, path, body, want, append(headers, "User-Agent", "WebDAVFS/4.0")...)
	}
	finder(a, "MKCOL", base, "", 201)
	finder(ro, "PUT", metadata, "", 403)
	finder(a, "LOCK", metadata, davExclusive, 403)

	// WebDAVFS starts the copy with an empty PUT, then locks and writes the file.
	etag := finder(a, "PUT", metadata, "", 201).Header().Get("ETag")
	finder(a, "PUT", metadata, "", 412, "If-None-Match", "*")
	token := finder(a, "LOCK", metadata, davExclusive, 200, "If-Match", etag).Header().Get("Lock-Token")
	f.restart()
	finder(b, "PUT", metadata, "second device", 423)
	finder(b, "UNLOCK", metadata, "", 403, "Lock-Token", token)
	finder(a, "PUT", metadata, "blocked", 423)
	finder(a, "DELETE", metadata, "", 423)
	finder(a, "PUT", metadata, "layout", 204, "If", "("+token+")")
	finder(a, "UNLOCK", metadata, "", 204, "Lock-Token", token)
	finder(a, "PUT", metadata, "stale", 412, "If-Match", etag)
	finder(a, "PUT", base+"._.DS_Store", "sidecar", 201)
	finder(a, "PUT", base+"._photo.jpg", "attributes", 201)
	finder(a, "PUT", base+"photo.jpg", "photo", 201)
	if got := finder(a, "GET", "/"+f.vid+"/Copy/.DS_Store", "", 200).Body.String(); got != "layout" {
		t.Fatal("Finder could not read its own metadata", got)
	}
	if !strings.Contains(finder(a, "PROPFIND", metadata, "", 207).Body.String(), "getcontentlength>6<") {
		t.Fatal("metadata missing from direct PROPFIND")
	}
	f.restart()
	if got := finder(b, "GET", metadata, "", 200).Body.String(); got != "layout" {
		t.Fatal("saved view missing after restart on second device", got)
	}
	if got := finder(b, "GET", base+"._.DS_Store", "", 200).Body.String(); got != "sidecar" {
		t.Fatal("metadata companion missing after restart", got)
	}
	admin := f.cookie
	other, cookie := f.testReader("other")
	run(f.s.db, "INSERT INTO grants VALUES(?,?,?)", f.vid, other, All)
	f.cookie = cookie
	another := f.mountPassword(false).Password
	f.cookie = admin
	finder(another, "GET", metadata, "", 404)
	finder(another, "PUT", metadata, "other view", 201)
	if got := finder(a, "GET", metadata, "", 200).Body.String(); got != "layout" {
		t.Fatal("another account overwrote the view", got)
	}
	if strings.Contains(f.dav(a, "PROPFIND", base, "", 207, "Depth", "1").Body.String(), ".DS_Store") {
		t.Fatal("private layout exposed in directory listing")
	}
	f.dav(a, "GET", metadata, "", 404)
	f.dav(a, "PUT", metadata, "overwrite", 403)
	for _, leaf := range []string{".DS_Store", "._.DS_Store"} {
		if _, err := os.Stat(f.file("Copy/" + leaf)); !os.IsNotExist(err) {
			t.Fatal("private metadata on drive", leaf)
		}
	}
	for leaf, want := range map[string]string{"photo.jpg": "photo", "._photo.jpg": "attributes"} {
		if got := string(checked(os.ReadFile(f.file("Copy/" + leaf)))); got != want {
			t.Fatal("copy lost data", leaf)
		}
	}
	finder(a, "DELETE", metadata, "", 204)
	finder(a, "GET", metadata, "", 404)
	finder(a, "PUT", metadata, "superseded", 201)
	finder(a, "LOCK", metadata, davExclusive, 200)
	check(os.WriteFile(f.file("Copy/.DS_Store"), []byte("existing"), 0600))
	finder(a, "PUT", metadata, "overwrite", 403)
	if got := finder(a, "GET", metadata, "", 200).Body.String(); got != "existing" {
		t.Fatal("cache shadowed a real file")
	}
	finder(a, "DELETE", metadata, "", 204)
	finder(a, "GET", metadata, "", 404)
	finder(a, "PUT", metadata, strings.Repeat("x", finderMaxSize+1), 413)
	finder(a, "PUT", metadata, "private", 201)
	finder(a, "PUT", metadata, "updated", 204)
	cfg := *f.s.settings.Load()
	cfg.WebDAVBlockDSStore = false
	f.call("PUT", "admin/settings", cfg, 200)
	finder(a, "GET", metadata, "", 404)
	cfg = *f.s.settings.Load()
	cfg.WebDAVBlockDSStore = true
	f.call("PUT", "admin/settings", cfg, 200)
	if got := finder(a, "GET", metadata, "", 200).Body.String(); got != "updated" {
		t.Fatal("toggling private storage lost the saved layout")
	}
	cfg = *f.s.settings.Load()
	cfg.WebDAVBlockDSStore = false
	f.call("PUT", "admin/settings", cfg, 200)
	finder(a, "PUT", metadata, "saved", 201)
	if got := string(checked(os.ReadFile(f.file("Copy/.DS_Store")))); got != "saved" {
		t.Fatal("metadata not saved with blocking off")
	}
}

func TestWebDAVFinderRevocation(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	d := f.mountPassword(false)
	r, w := io.Pipe()
	defer w.Close()
	req := httptest.NewRequest("PUT", "https://files.example/"+f.vid+"/.DS_Store", r)
	req.SetBasicAuth("lunaris", d.Password)
	req.Header.Set("User-Agent", "WebDAVFS/4.0")
	res := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer r.Close()
		f.s.ServeHTTP(res, req)
	}()
	_, err := io.WriteString(w, "partial")
	check(err)
	f.call("DELETE", "devices/"+d.ID, nil, 200)
	check(w.Close())
	<-done
	if res.Code != 401 || len(f.s.protocols.finder.files) != 0 {
		t.Fatal("revoked app password published metadata", res.Code)
	}
}

func TestFinderFolderIdentity(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	pass := f.mountPassword(false).Password
	uri := "/" + f.vid + "/"
	dav := func(method, name, data string, want int, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		return f.dav(pass, method, uri+name, data, want, append(headers, "User-Agent", "WebDAVFS/4.0")...)
	}
	dav("MKCOL", "original", "", 201)
	data := strings.Repeat("x", 1<<20)
	etag := dav("PUT", "original/.DS_Store", data, 201).Header().Get("ETag")
	dav("MOVE", "original", "", 201, "Destination", uri+"new")
	f.restart()
	got := dav("GET", "new/.DS_Store", "", 200)
	if got.Body.String() != data || got.Header().Get("ETag") != etag {
		t.Fatal("layout changed across rename and restart")
	}
	dav("MKCOL", "original", "", 201)
	dav("GET", "original/.DS_Store", "", 404)
	check(os.Rename(f.file("new"), f.file("moved-externally")))
	check(os.Mkdir(f.file("new"), 0700))
	dav("GET", "new/.DS_Store", "", 404)
}

func TestFinderMetadataSettings(t *testing.T) {
	f := setup(t)
	const endpoint = "admin/settings"
	get := func() object {
		var view struct{ Settings object }
		check(json.Unmarshal(f.call("GET", endpoint, nil, 200).Body.Bytes(), &view))
		return view.Settings
	}
	want := func(limit int64, days int) {
		t.Helper()
		got := f.s.settings.Load().FinderMetadata
		if got.LimitMiB != limit || got.ExpiryDays != days {
			t.Fatalf("got Finder settings %+v, want %d MiB and %d days", got, limit, days)
		}
	}
	want(256, 90)
	cfg := get()
	for _, bad := range []object{
		{"LimitMiB": 0}, {"LimitMiB": -1}, {"LimitMiB": 1<<20 + 1}, {"LimitMiB": 1.5},
		{"ExpiryDays": -1}, {"ExpiryDays": 3651}, {"ExpiryDays": 0.5},
	} {
		cfg["FinderMetadata"] = bad
		f.call("PUT", endpoint, cfg, 400)
	}
	want(256, 90)
	cfg["FinderMetadata"] = object{"LimitMiB": 1 << 20, "ExpiryDays": 3650}
	f.call("PUT", endpoint, cfg, 200)
	want(1<<20, 3650)
	cfg = get()
	cfg["FinderMetadata"] = object{"ExpiryDays": 0}
	f.call("PUT", endpoint, cfg, 200)
	cfg = get()
	delete(cfg, "FinderMetadata")
	f.call("PUT", endpoint, cfg, 200)
	f.restart()
	want(1<<20, 0)
	run(f.s.db, "UPDATE settings SET value=json_remove(value,'$.FinderMetadata') WHERE key='runtime'")
	f.restart()
	want(256, 90)
}

func TestFinderStoreBounds(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	pass := f.mountPassword(false).Password
	dav := func(method, name, data string, want int, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		return f.dav(pass, method, "/"+f.vid+"/"+name+"/.DS_Store", data, want, append(headers, "User-Agent", "WebDAVFS/4.0")...)
	}
	store := f.s.finderStore()
	set := func(limit int64, days int) {
		t.Helper()
		cfg := *f.s.settings.Load()
		cfg.FinderMetadata = FinderMetadataSettings{LimitMiB: limit, ExpiryDays: days}
		f.call("PUT", "admin/settings", cfg, 200)
	}
	// The settings request schedules cleanup even without a new Finder write.
	waitForCount := func(want int) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for {
			f.s.mu.Lock()
			n := len(store.files)
			f.s.mu.Unlock()
			if n == want {
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("got %d saved layouts, want %d", n, want)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	for _, dir := range []string{"one", "two", "three"} {
		check(os.Mkdir(f.file(dir), 0700))
	}
	half := strings.Repeat("x", 512<<10)
	dav("PUT", "one", half, 201)
	lock := dav("LOCK", "one", davExclusive, 200).Header().Get("Lock-Token")
	dav("PUT", "two", half, 201)
	dav("PUT", "three", "3", 201)
	set(1, 0)
	waitForCount(2)
	dav("GET", "two", "", 404)
	dav("GET", "one", "", 200)
	dav("PUT", "two", half+half+"x", 507)
	dav("PUT", "three", half+"3", 507)
	if dav("GET", "three", "", 200).Body.String() != "3" {
		t.Fatal("failed write lost previous view")
	}
	f.s.mu.Lock()
	store.order.Front().Value.(*finderFile).info.mtime = time.Now().Add(-100 * 24 * time.Hour)
	f.s.mu.Unlock()
	dav("UNLOCK", "one", "", 204, "Lock-Token", lock)
	f.s.trimFinderMetadata()
	dav("GET", "one", "", 200)
	set(1, 30)
	waitForCount(1)
	dav("GET", "one", "", 404)
	check(store.root.WriteFile(token()+".pending", []byte("partial"), 0600))
	f.restart()
	dav("GET", "one", "", 404)
	dav("GET", "three", "", 200)
	entries := checked(os.ReadDir(filepath.Join(f.s.Config.Data, "finder")))
	if len(entries) != 1 || !strings.HasSuffix(entries[0].Name(), ".view") {
		t.Fatal("orphaned files", entries)
	}
}

func TestFinderStorePrivate(t *testing.T) {
	base := t.TempDir()
	check(os.Symlink(t.TempDir(), filepath.Join(base, "finder")))
	if store, err := openFinderStore(base); err == nil {
		store.root.Close()
		t.Fatal("accepted a symlink as private storage")
	}
}

// macOS keeps the view for the drive itself in its parent's .DS_Store.
func TestFinderMountRoot(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	a, b := f.mountPassword(false).Password, f.mountPassword(true).Password
	dav := func(pass, method, name, data string, want int, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		return f.dav(pass, method, name, data, want, append(headers, "User-Agent", "WebDAVFS/4.0")...)
	}
	const root = "/.DS_Store"
	drive := "/" + f.vid + root
	dav(b, "PUT", root, "x", 403)
	dav(a, "MKCOL", root, "", 403)
	dav(a, "PUT", root, "drive view", 201)
	if strings.Contains(dav(b, "PROPFIND", root, "", 207).Body.String(), "lockentry") {
		t.Fatal("read-only device advertised a write lock")
	}
	dav(a, "PUT", drive, "folder view", 201)
	lock := dav(a, "LOCK", root, davExclusive, 200)
	if !strings.Contains(lock.Body.String(), "<href>/.DS_Store</href>") {
		t.Fatal("incorrect lock root", lock.Body)
	}
	token := lock.Header().Get("Lock-Token")
	dav(a, "PUT", root, "locked", 423)
	dav(a, "PUT", drive, "independent", 204)
	f.restart()
	dav(a, "PUT", root, "saved", 204, "If", "("+token+")")
	dav(a, "UNLOCK", root, "", 204, "Lock-Token", token)
	if got := dav(b, "GET", root, "", 200).Body.String(); got != "saved" {
		t.Fatal(got)
	}
	if got := dav(a, "GET", drive, "", 200).Body.String(); got != "independent" {
		t.Fatal(got)
	}
	second := f.postWhenStorageIdle("admin/volume", object{"name": "Second drive", "root": t.TempDir()})
	if second.Code != 200 {
		t.Fatal(second.Body)
	}
	var all mountPassword
	check(json.Unmarshal(f.call("POST", "devices", object{"label": "All drives"}, 200).Body.Bytes(), &all))
	dav(all.Password, "GET", root, "", 404)
	dav(all.Password, "PUT", root, "two drives", 201)
	if got := dav(a, "GET", root, "", 200).Body.String(); got != "saved" {
		t.Fatal("different drive scope exposed", got)
	}
	// One writable drive is enough to store the account's mount view.
	other, cookie := f.testReader("mixed")
	for i, v := range f.s.volumes(user{Admin: true}) {
		rights := List | Read
		if i == 1 {
			rights = All
		}
		run(f.s.db, "INSERT INTO grants VALUES(?,?,?)", v.ID, other, rights)
	}
	admin := f.cookie
	f.cookie = cookie
	var mixed mountPassword
	check(json.Unmarshal(f.call("POST", "devices", object{"label": "Mixed access"}, 200).Body.Bytes(), &mixed))
	f.cookie = admin
	dav(mixed.Password, "GET", root, "", 404)
	dav(mixed.Password, "PUT", root, "own layout", 201)
	dav(mixed.Password, "PUT", root, "changed", 204)
	dav(a, "DELETE", root, "", 204)
	dav(a, "GET", root, "", 404)
	dav(a, "GET", drive, "", 200)
}
