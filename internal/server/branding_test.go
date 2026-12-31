package server

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestBranding(t *testing.T) {
	f := setup(t)
	c := *f.s.settings.Load()
	c.Appearance.Icon = "https://example.org/logo"
	f.call("PUT", "admin/settings", c, 400)
	c.Appearance.Icon = ""
	c.Appearance.AppName = strings.Repeat("x", 49)
	f.call("PUT", "admin/settings", c, 400)
	if !c.Appearance.ShowUploadProgress || !c.Appearance.ShowNowPlaying {
		t.Fatal("expected upload and playback titles by default")
	}
	c.Appearance.ShowUploadProgress = false
	c.Appearance.ShowNowPlaying = false
	c.Appearance.AppName = " Northstar "
	c.Appearance.LoginTitle = "Our files"
	c.Appearance.LoginSubtitle = "Sign in here"
	c.Appearance.TabTitle = "Northstar & Co"
	f.call("PUT", "admin/settings", c, 200)
	const path = "admin/icon?revision=2"
	f.call("PUT", path, []byte("<svg/>"), 400)
	var b bytes.Buffer
	check(png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 513, 10))))
	f.call("PUT", path, b.Bytes(), 400)
	b.Reset()
	check(png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 64, 64))))
	b.WriteString("metadata")
	f.call("PUT", path, b.Bytes(), 200)
	f.call("PUT", path, b.Bytes(), 409)
	f.call("PUT", "admin/favicon?revision=3", b.Bytes(), 200)
	f.restart()
	a := f.s.settings.Load().Appearance
	if a.ShowUploadProgress || a.ShowNowPlaying {
		t.Fatal("tab title preferences were lost")
	}
	if a.AppName != "Northstar" || a.LoginTitle != "Our files" || a.LoginSubtitle != "Sign in here" || a.TabTitle != "Northstar & Co" || a.Icon != "/api/v1/icon?v=3" || a.Favicon != "/api/v1/favicon?v=4" {
		t.Fatal(a)
	}
	if !strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "Northstar.zip") || (Appearance{AppName: "My / Files"}).archiveName() != "My _ Files.zip" {
		t.Fatal("incorrect ZIP name")
	}
	admin := f.cookie
	f.cookie = ""
	f.call("DELETE", "admin/icon?revision=4", nil, 401)
	for _, kind := range []string{"icon", "favicon"} {
		w := f.call("GET", kind, nil, 200)
		if w.Header().Get("Content-Type") != "image/png" || strings.Contains(w.Body.String(), "metadata") {
			t.Fatal("unsafe icon response")
		}
	}
	f.cookie = admin
	f.post("admin/user", object{"name": "visitor", "password": "guest-password"})
	f.cookie = f.call("POST", "login", object{"name": "visitor", "password": "guest-password"}, 200).Result().Cookies()[0].Value
	f.call("PUT", "admin/icon?revision=4", b.Bytes(), 403)
	f.call("DELETE", "admin/favicon?revision=4", nil, 403)
	f.cookie = admin
	f.call("DELETE", "admin/favicon?revision=4", nil, 200)
	f.call("GET", "favicon", nil, 404)
	f.call("GET", "icon", nil, 200)
	f.call("DELETE", "admin/icon?revision=5", nil, 200)
	f.call("GET", "icon", nil, 404)
}
func TestEscapedMetadata(t *testing.T) {
	ui := fstest.MapFS{"index.html": {Data: []byte(`<title>Lunaris</title><meta name="application-name" content="Lunaris"><link rel="icon" href="/moon.svg">`)}}
	w := httptest.NewRecorder()
	serveApp(w, ui, Appearance{AppName: `"><script>`, TabTitle: "</title><script>", Icon: "/api/v1/icon?v=4"}, "system")
	page := w.Body.String()
	if strings.Contains(page, "<script>") || !strings.Contains(page, "&lt;/title&gt;") || !strings.Contains(page, `href="/api/v1/icon?v=4"`) {
		t.Fatal(page)
	}
}

func TestProviderIcon(t *testing.T) {
	f := setup(t)
	c := *f.s.settings.Load()
	c.Appearance.ProviderIcon = "https://example.org/logo"
	f.call("PUT", "admin/settings", c, 400)
	f.call("PUT", "admin/provider-icon?revision=1", []byte("<svg/>"), 400)
	var b bytes.Buffer
	check(png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 64, 64))))
	f.call("PUT", "admin/provider-icon?revision=1", b.Bytes(), 200)
	f.restart()
	admin := f.cookie
	f.cookie = ""
	f.call("GET", "provider-icon?v=2", nil, 200)
	if !strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "/api/v1/provider-icon?v=2") {
		t.Fatal("missing provider icon")
	}
	f.call("DELETE", "admin/provider-icon?revision=2", nil, 401)
	f.cookie = admin
	f.call("DELETE", "admin/provider-icon?revision=1", nil, 409)
	f.call("DELETE", "admin/provider-icon?revision=2", nil, 200)
	f.call("GET", "provider-icon", nil, 404)
	if f.s.settings.Load().Appearance.ProviderIcon != "" {
		t.Fatal("provider icon not reset")
	}
}

func TestPublicTitle(t *testing.T) {
	for template, want := range map[string]string{
		"": "Files", "{folder} · {app}": "Files", "{volume}{path}": "Files", "{path}": "Files", "{app} Space": "Files Space", "Library": "Library",
	} {
		if got := publicTitle(template, "Files"); got != want {
			t.Errorf("%q gave %q, want %q", template, got, want)
		}
	}
}

func TestThemeIcons(t *testing.T) {
	f := setup(t)
	var b bytes.Buffer
	check(png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 8, 8))))
	for _, kind := range []string{"dark-icon", "dark-provider-icon"} {
		f.call("PUT", "admin/"+kind+"?revision=1", []byte("<svg/>"), 400)
	}
	f.call("PUT", "admin/dark-icon?revision=1", b.Bytes(), 200)
	f.call("PUT", "admin/dark-provider-icon?revision=1", b.Bytes(), 409)
	f.call("PUT", "admin/dark-provider-icon?revision=2", b.Bytes(), 200)
	f.restart()
	c := *f.s.settings.Load()
	a := c.Appearance
	if a.DarkIcon != "/api/v1/dark-icon?v=2" || a.DarkProviderIcon != "/api/v1/dark-provider-icon?v=3" ||
		a.Icon != "" || a.ProviderIcon != "" || a.Favicon != "" {
		t.Fatal(a)
	}
	c.Appearance.DarkIcon = "https://example.org/image"
	f.call("PUT", "admin/settings", c, 400)
	c.Appearance = a
	c.Appearance.DarkProviderIcon = ""
	f.call("PUT", "admin/settings", c, 400)
	// A client that predates theme variants can still save unrelated settings.
	var old struct {
		Settings object `json:"settings"`
	}
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &old))
	m := old.Settings["Appearance"].(map[string]any)
	delete(m, "DarkIcon")
	delete(m, "DarkProviderIcon")
	m["AppName"] = "Night"
	f.call("PUT", "admin/settings", old.Settings, 200)
	admin := f.cookie
	f.cookie = ""
	me := f.call("GET", "me", nil, 200).Body.String()
	for _, path := range []string{a.DarkIcon, a.DarkProviderIcon} {
		if !strings.Contains(me, path) {
			t.Errorf("missing %s from public profile", path)
		}
		if got := f.call("GET", strings.TrimPrefix(path, "/api/v1/"), nil, 200).Header().Get("Content-Type"); got != "image/png" {
			t.Error(got)
		}
	}
	f.call("DELETE", "admin/dark-icon?revision=4", nil, 401)
	f.cookie = admin
	f.post("admin/user", object{"name": "visitor", "password": "guest-password"})
	f.cookie = f.call("POST", "login", object{"name": "visitor", "password": "guest-password"}, 200).Result().Cookies()[0].Value
	f.call("DELETE", "admin/dark-provider-icon?revision=4", nil, 403)
	f.call("PUT", "admin/dark-icon?revision=4", b.Bytes(), 403)
	f.cookie = admin
	f.call("DELETE", "admin/dark-icon?revision=4", nil, 200)
	f.call("GET", "dark-icon", nil, 404)
	f.call("GET", "dark-provider-icon", nil, 200)
	f.call("DELETE", "admin/dark-provider-icon?revision=5", nil, 200)
	f.call("GET", "dark-provider-icon", nil, 404)
}

func TestThemeIconMetadata(t *testing.T) {
	ui := fstest.MapFS{"index.html": {Data: []byte(`<link rel="icon" href="/moon.svg" /><link rel="apple-touch-icon" href="/moon.svg" />`)}}
	render := func(a Appearance, theme string) string {
		w := httptest.NewRecorder()
		serveApp(w, ui, a, theme)
		return w.Body.String()
	}
	for theme, icon := range map[string]string{"light": "/moon.svg", "dark": "/moon-dark.svg"} {
		if got := render(Appearance{}, theme); strings.Count(got, `href="`+icon+`"`) != 2 || strings.Contains(got, "media=") {
			t.Error(got)
		}
	}
	if got := render(Appearance{}, "system"); strings.Count(got, `href="/moon.svg" media="(prefers-color-scheme: light)"`) != 2 ||
		strings.Count(got, `href="/moon-dark.svg" media="(prefers-color-scheme: dark)"`) != 2 {
		t.Error(got)
	}
	if got := render(Appearance{Icon: "/light"}, "dark"); strings.Count(got, `href="/light"`) != 2 {
		t.Error(got)
	}
	a := Appearance{DarkIcon: "/dark"}
	if got := render(a, "light"); strings.Count(got, `href="/dark"`) != 2 {
		t.Error(got)
	}
	a.Icon = "/light"
	for _, theme := range []string{"light", "dark"} {
		if got := render(a, theme); strings.Count(got, `href="/`+theme+`"`) != 2 || strings.Contains(got, "media=") {
			t.Error(got)
		}
	}
	if got := render(a, "system"); strings.Count(got, `href="/dark" media="(prefers-color-scheme: dark)"`) != 2 ||
		strings.Count(got, `href="/light" media="(prefers-color-scheme: light)"`) != 2 {
		t.Error(got)
	}
	a.Favicon = "/fixed"
	if got := render(a, "system"); strings.Count(got, `rel="icon"`) != 1 || !strings.Contains(got, `rel="icon" href="/fixed" />`) {
		t.Error(got)
	}
}
