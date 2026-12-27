package server

import (
	"bytes"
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
	const path = "admin/icon?revision=3"
	f.call("PUT", path, []byte("<svg/>"), 400)
	var b bytes.Buffer
	check(png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 513, 10))))
	f.call("PUT", path, b.Bytes(), 400)
	b.Reset()
	check(png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 64, 64))))
	b.WriteString("metadata")
	f.call("PUT", path, b.Bytes(), 200)
	f.call("PUT", path, b.Bytes(), 409)
	f.call("PUT", "admin/favicon?revision=4", b.Bytes(), 200)
	f.restart()
	a := f.s.settings.Load().Appearance
	if a.ShowUploadProgress || a.ShowNowPlaying {
		t.Fatal("tab title preferences were lost")
	}
	if a.AppName != "Northstar" || a.LoginTitle != "Our files" || a.LoginSubtitle != "Sign in here" || a.TabTitle != "Northstar & Co" || a.Icon != "/api/v1/icon?v=4" || a.Favicon != "/api/v1/favicon?v=5" {
		t.Fatal(a)
	}
	if !strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "Northstar.zip") || (Appearance{AppName: "My / Files"}).archiveName() != "My _ Files.zip" {
		t.Fatal("incorrect ZIP name")
	}
	admin := f.cookie
	f.cookie = ""
	f.call("DELETE", "admin/icon?revision=5", nil, 401)
	for _, kind := range []string{"icon", "favicon"} {
		w := f.call("GET", kind, nil, 200)
		if w.Header().Get("Content-Type") != "image/png" || strings.Contains(w.Body.String(), "metadata") {
			t.Fatal("unsafe icon response")
		}
	}
	f.cookie = admin
	f.post("admin/user", object{"name": "visitor", "password": "guest-password"})
	f.cookie = f.call("POST", "login", object{"name": "visitor", "password": "guest-password"}, 200).Result().Cookies()[0].Value
	f.call("PUT", "admin/icon?revision=5", b.Bytes(), 403)
	f.call("DELETE", "admin/favicon?revision=5", nil, 403)
	f.cookie = admin
	f.call("DELETE", "admin/favicon?revision=5", nil, 200)
	f.call("GET", "favicon", nil, 404)
	f.call("GET", "icon", nil, 200)
	f.call("DELETE", "admin/icon?revision=6", nil, 200)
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
	f.call("PUT", "admin/provider-icon?revision=2", []byte("<svg/>"), 400)
	var b bytes.Buffer
	check(png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 64, 64))))
	f.call("PUT", "admin/provider-icon?revision=2", b.Bytes(), 200)
	f.restart()
	admin := f.cookie
	f.cookie = ""
	f.call("GET", "provider-icon?v=3", nil, 200)
	if !strings.Contains(f.call("GET", "me", nil, 200).Body.String(), "/api/v1/provider-icon?v=3") {
		t.Fatal("missing provider icon")
	}
	f.call("DELETE", "admin/provider-icon?revision=3", nil, 401)
	f.cookie = admin
	f.call("DELETE", "admin/provider-icon?revision=2", nil, 409)
	f.call("DELETE", "admin/provider-icon?revision=3", nil, 200)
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
