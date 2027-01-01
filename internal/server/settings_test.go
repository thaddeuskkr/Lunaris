package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
)

func TestFirstSetup(t *testing.T) {
	root := t.TempDir()
	t.Setenv("LUNARIS_LISTEN", "0.0.0.0:9876")
	t.Setenv("LUNARIS_DATA_DIR", filepath.Join(root, "private"))
	t.Setenv("LUNARIS_STORAGE_BASE", root)
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	f := fixture{T: t, origin: "http://127.0.0.1:9876"}
	f.restart()
	defer func() { f.s.Close() }()
	key := f.s.SetupToken()
	info := f.call("GET", "me", nil, 200).Body.String()
	if !strings.Contains(info, `"callback":"`+f.origin+`/api/v1/oidc/callback"`) {
		t.Fatal("setup callback does not match the request")
	}
	if key == "" || strings.Contains(info, key) || !strings.Contains(info, `"setup":true`) {
		t.Fatal("setup disclosure")
	}
	f.call("GET", "admin/settings", nil, 401)
	f.call("POST", "login", object{"name": "admin", "password": "password"}, 403)
	in := object{"username": "admin", "password": "test password 123", "token": "invalid", "volumes": []rootInput{{"Test", root}}}
	f.call("POST", "setup", in, 403)
	in["token"] = key
	f.call("POST", "setup", in, 400)
	outside := t.TempDir()
	link := filepath.Join(root, "link")
	check(os.Symlink(outside, link))
	in["volumes"] = []rootInput{{"External", link}}
	f.call("POST", "setup", in, 403)
	a := filepath.Join(root, "a")
	b := filepath.Join(root, "b")
	check(os.Mkdir(a, 0700))
	check(os.Mkdir(b, 0700))
	in["volumes"] = []rootInput{{"One", a}, {"Two", filepath.Join(root, "absent")}}
	if got := f.call("POST", "setup", in, 400).Header().Get("X-Lunaris-Failed-Index"); got != "1" {
		t.Fatalf("setup error index %q", got)
	}
	in["volumes"] = []rootInput{{"One", a}, {"One", b}}
	f.call("POST", "setup", in, 409)
	if len(f.s.rows("SELECT * FROM users")) != 0 || len(f.s.rows("SELECT * FROM volumes")) != 0 {
		t.Fatal("partially initialized")
	}
	in["volumes"] = []rootInput{{"One", a}, {"Two", b}}
	var wg sync.WaitGroup
	results := make(chan int, 2)
	for range 2 {
		wg.Go(func() {
			w := httptest.NewRecorder()
			f.s.ServeHTTP(w, f.request("POST", "setup", in))
			results <- w.Code
		})
	}
	wg.Wait()
	if a, b := <-results, <-results; a+b != 609 {
		t.Fatal(a, b)
	}
	f.restart()
	if f.s.SetupToken() != "" || len(f.s.volumes(user{Admin: true})) != 2 {
		t.Fatal("lost setup")
	}
	f.call("POST", "setup", in, 409)
	f.call("POST", "login", object{"name": "admin", "password": "test password 123"}, 200)
}
func TestSettingsAndWallpaper(t *testing.T) {
	f := setup(t)
	c := *f.s.settings.Load()
	c.Appearance.Background = "linear-gradient(135deg, #111111, #3388bb)"
	c.SessionHours = 9
	f.call("PUT", "admin/settings", c, 200)
	f.call("PUT", "admin/settings", c, 409)
	c = *f.s.settings.Load()
	c.OIDC.Only = true
	f.call("PUT", "admin/settings", c, 400)
	c.OIDC.Only = false
	c.Appearance.Wallpaper = "/etc/passwd"
	f.call("PUT", "admin/settings", c, 400)
	f.call("PUT", "admin/wallpaper?revision=2", []byte("malformed"), 400)
	png := []byte("\x89PNG\r\n\x1a\nexample")
	f.call("PUT", "admin/wallpaper?revision=2", png, 200)
	f.restart()
	if f.s.settings.Load().SessionHours != 9 || !strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "linear-gradient") {
		t.Fatal("lost settings")
	}
	if f.call("GET", "wallpaper", nil, 200).Body.String() != string(png) {
		t.Fatal("wallpaper lost")
	}
	f.post("admin/user", object{"name": "guest", "password": "guest-password"})
	admin := f.cookie
	f.cookie = f.call("POST", "login", object{"name": "guest", "password": "guest-password"}, 200).Result().Cookies()[0].Value
	f.call("GET", "admin/settings", nil, 403)
	f.call("PUT", "admin/settings", c, 403)
	f.call("PUT", "admin/wallpaper?revision=3", png, 403)
	f.call("POST", "admin/volume", object{"name": "unauthorized", "root": t.TempDir()}, 403)
	f.cookie = admin
	c = *f.s.settings.Load()
	c.Appearance.Background = "#273455"
	c.Appearance.WallpaperHidden = true
	f.call("PUT", "admin/settings", c, 200)
	f.restart()
	if !f.s.settings.Load().Appearance.WallpaperHidden || f.call("GET", "wallpaper", nil, 200).Body.String() != string(png) {
		t.Fatal("using a solid colour should keep the uploaded image")
	}
	f.call("DELETE", "admin/wallpaper?revision=4", nil, 200)
	c = *f.s.settings.Load()
	if c.Appearance.WallpaperHidden || c.Appearance.Wallpaper != "" || c.Appearance.Background != "#273455" {
		t.Fatal("unexpected wallpaper fallback", c.Appearance)
	}
	c.Appearance.WallpaperHidden = true
	f.call("PUT", "admin/settings", c, 400)
	f.call("GET", "wallpaper", nil, 404)
}
func TestRootReplacement(t *testing.T) {
	f := setup(t)
	check(os.WriteFile(f.file("original"), []byte("old"), 0600))
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	uid := f.post("admin/user", object{"name": "reader", "password": "reader-password"})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List | Read}, 200)
	dest := t.TempDir()
	check(os.WriteFile(filepath.Join(dest, "original"), []byte("new"), 0600))
	in := object{"id": f.vid, "name": "New", "root": dest}
	f.call("POST", "admin/volume", in, 409)
	in["confirm"] = true
	id := f.post("uploads", f.upload("pending", []byte("a")))
	f.call("POST", "admin/volume", in, 409)
	f.call("DELETE", "uploads/"+id, nil, 200)
	f.s.rootsMu.RLock()
	f.call("POST", "admin/volume", in, 409)
	f.s.rootsMu.RUnlock()
	next := f.post("admin/volume", in)
	if next == f.vid || len(f.s.volumes(user{ID: uid})) > 0 {
		t.Fatal("inherited access")
	}
	f.call("GET", "files/"+page.Items[0].ID, nil, 404)
	f.call("GET", "files?volume="+next, nil, 200)
	f.restart()
	if len(f.s.volumes(user{Admin: true})) != 1 {
		t.Fatal("lost root")
	}
	w := f.postWhenStorageIdle("admin/volume", object{"id": next, "remove": true, "confirm": true})
	if w.Code != 200 {
		t.Fatalf("detach after restart: %d %s", w.Code, w.Body)
	}
	for _, file := range []string{f.file("original"), filepath.Join(dest, "original")} {
		if _, e := os.Stat(file); e != nil {
			t.Fatal(e)
		}
	}
}
func TestLiveIdentityChanges(t *testing.T) {
	f := setup(t)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		respond(w, object{"issuer": "http://" + r.Host, "authorization_endpoint": "http://" + r.Host + "/auth", "token_endpoint": "http://" + r.Host + "/token"})
	}))
	defer provider.Close()
	issuer := provider.URL
	c := *f.s.settings.Load()
	c.OIDC.Issuer = issuer
	c.OIDC.Client = "client"
	c.OIDC.Secret = "private-secret"
	f.call("PUT", "admin/settings", c, 200)
	f.call("GET", "oidc", nil, 302)
	for _, path := range []string{"admin/settings", "me", "admin"} {
		if strings.Contains(f.call("GET", path, nil, 200).Body.String(), "private-secret") {
			t.Fatal("disclosed a client secret")
		}
	}
	c = *f.s.settings.Load()
	c.OIDC.Secret = ""
	c.Appearance.Blur = 31
	f.call("PUT", "admin/settings", c, 200)
	f.restart()
	if f.s.settings.Load().OIDC.Secret != "private-secret" {
		t.Fatal("secret overwritten")
	}
	f.call("GET", "oidc", nil, 302)
	c = *f.s.settings.Load()
	c.OIDC.Issuer += " bad"
	f.call("PUT", "admin/settings", c, 400)
	f.call("GET", "oidc", nil, 302)
	c.OIDC = defaults().OIDC
	f.call("PUT", "admin/settings", c, 200)
	f.call("GET", "oidc", nil, 404)
	if len(f.s.rows("SELECT * FROM flows")) != 0 {
		t.Fatal("stale flow")
	}
}

func TestBooleanEnvironment(t *testing.T) {
	t.Setenv("LUNARIS_DATA_DIR", t.TempDir())
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	t.Setenv("LUNARIS_SFTP_LISTEN", "")
	t.Setenv("LUNARIS_MEDIA_TOOLS", "0")
	for _, tc := range []struct {
		webdav, portable      string
		wantDAV, wantPortable bool
	}{
		{"", "", false, false},
		{"1", "0", true, false},
		{"0", "1", false, true},
		{"true", "false", true, false},
		{"false", "true", false, true},
		{"TRUE", "TrUe", true, true},
		{"FaLsE", "FALSE", false, false},
	} {
		t.Setenv("LUNARIS_WEBDAV", tc.webdav)
		t.Setenv("LUNARIS_PORTABLE_IDENTITIES", tc.portable)
		s, err := New(fstest.MapFS{})
		if err != nil {
			t.Errorf("WebDAV=%q portable identities=%q: %v", tc.webdav, tc.portable, err)
			continue
		}
		if s.protocols.dav != tc.wantDAV || s.portable != tc.wantPortable {
			t.Errorf("WebDAV=%q portable identities=%q: got %t, %t", tc.webdav, tc.portable, s.protocols.dav, s.portable)
		}
		s.Close()
	}
}

func TestInvalidEnvironment(t *testing.T) {
	t.Setenv("LUNARIS_DATA_DIR", t.TempDir())
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	for _, name := range []string{"LUNARIS_WEBDAV", "LUNARIS_PORTABLE_IDENTITIES"} {
		t.Run(name, func(t *testing.T) {
			t.Setenv(name, "yes")
			if s, err := New(fstest.MapFS{}); err == nil {
				s.Close()
				t.Errorf("accepted invalid %s", name)
			} else if !strings.Contains(err.Error(), name) {
				t.Errorf("expected error naming %s, got %v", name, err)
			}
		})
	}
	for _, value := range []string{
		"https://files.example/path", "https://files.example,", "https://user@files.example",
		"https://files.example:0", "https://files.example?query", "https://files.example#",
		"https://files.example,https://FILES.example:443", "http://[::1]:65536",
	} {
		t.Setenv("LUNARIS_PUBLIC_URL", value)
		if s, e := New(fstest.MapFS{}); e == nil {
			s.Close()
			t.Errorf("accepted invalid public origin %q", value)
		}
	}
}

// The YAML-era database already has users, paths, upload journals and an
// OIDC fingerprint, but no runtime settings or client secret in SQLite.
func TestExistingDatabaseSetup(t *testing.T) {
	f := setup(t)
	file := []byte("unfinished")
	m := f.upload("resume.txt", file)
	upload := f.post("uploads", m)
	f.call("PUT", "uploads/"+upload+"/0", file, 200)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	run(f.s.db, "UPDATE volumes SET root='home' WHERE id=?", f.vid)
	run(f.s.db, "DELETE FROM settings WHERE key='runtime'")
	run(f.s.db, "INSERT INTO settings VALUES('oidc','legacy')")
	f.restart()
	f.call("GET", "admin", nil, 401)
	info := f.call("GET", "me", nil, 200).Body.String()
	if !strings.Contains(info, `"hasAdmin":true`) || !strings.Contains(info, `"hasVolumes":true`) {
		t.Fatal("existing installation was not detected")
	}
	f.call("POST", "setup", object{"token": f.s.SetupToken()}, 200)
	f.call("GET", "admin", nil, 401)
	f.cookie = f.call("POST", "login", object{"name": "admin", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	if f.s.current(f.request("GET", "me", nil)).ID != uid {
		t.Fatal("account replaced")
	}
	if f.post("uploads", m) != upload {
		t.Fatal("pending transfer lost during upgrade")
	}
	f.call("POST", "uploads/"+upload+"/finish", nil, 200)
	got, e := os.ReadFile(f.file(m.Path))
	check(e)
	if string(got) != string(file) {
		t.Fatal("published file changed")
	}
}

func TestHeadingFont(t *testing.T) {
	f := setup(t)
	// Previously saved settings have only the interface font. Preserve
	// that choice and provide the current default for the missing field.
	run(f.s.db, "UPDATE settings SET value=json_set(json_remove(value,'$.Appearance.HeadingFont'),'$.Appearance.Font','DM Sans') WHERE key='runtime'")
	f.restart()
	c := *f.s.settings.Load()
	if c.Appearance.HeadingFont != "Inter" {
		t.Fatal("missing heading font default")
	}
	for _, bad := range []string{"  ", "url(external)", "Serif; color: red", strings.Repeat("a", 129)} {
		c.Appearance.HeadingFont = bad
		f.call("PUT", "admin/settings", c, 400)
	}
	c.Appearance.HeadingFont = " Avenir Next "
	f.call("PUT", "admin/settings", c, 200)
	var legacy object
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &legacy))
	snapshot := legacy["settings"].(object)
	delete(snapshot["Appearance"].(object), "HeadingFont")
	f.call("PUT", "admin/settings", snapshot, 200)
	f.restart()
	f.cookie = ""
	var me struct{ Appearance Appearance }
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
	if me.Appearance.HeadingFont != "Avenir Next" || me.Appearance.Font != "DM Sans" {
		t.Fatal("incorrect public fonts", me.Appearance)
	}
}

func TestAppearancePalettes(t *testing.T) {
	f := setup(t)
	// Simulate the original sidebar tint and a shared custom accent.
	run(f.s.db, "UPDATE settings SET value=json_set(json_remove(value,'$.Appearance.DarkBase','$.Appearance.DarkAccent'),'$.Appearance.Base','#e7ebfd','$.Appearance.Accent','#a53467') WHERE key='runtime'")
	f.restart()
	c := *f.s.settings.Load()
	a := &c.Appearance
	if a.Base != "#ffffff" || a.DarkBase != "#191c25" || a.DarkAccent != "#a53467" {
		t.Fatal("incorrect legacy palette", a.Style)
	}
	for _, field := range []*string{&a.Base, &a.Accent, &a.DarkBase, &a.DarkAccent, &a.Sidebar, &a.Surface, &a.Selection, &a.Folder, &a.DarkSidebar, &a.DarkSurface, &a.DarkSelection, &a.DarkFolder} {
		old := *field
		*field = "red"
		f.call("PUT", "admin/settings", c, 400)
		*field = old
	}
	a.DarkBase, a.DarkAccent, a.DarkSelection = "#031b17", "#6ddfc2", "#29403a"
	a.Sidebar, a.Surface, a.Folder = "#e5f5ed", "#f2fff4", "#047265"
	f.call("PUT", "admin/settings", c, 200)
	f.call("PUT", "admin/settings", c, 409)
	var legacy object
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &legacy))
	snapshot := legacy["settings"].(object)
	for _, field := range []string{"DarkBase", "DarkAccent", "DarkSelection", "Sidebar", "Surface", "Folder"} {
		delete(snapshot["Appearance"].(object), field)
	}
	f.call("PUT", "admin/settings", snapshot, 200)
	f.restart()
	var me struct{ Appearance Appearance }
	f.cookie = ""
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
	if me.Appearance.Style != a.Style {
		t.Fatal("palette did not survive a legacy save and restart", me.Appearance.Style)
	}
}
