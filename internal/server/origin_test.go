package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPublicOrigins(t *testing.T) {
	f := setup(t)
	f.s.Config.trustedProxies = parseTrustedProxies("192.0.2.0/31", f.s.Config.Listen)
	const proxy = "192.0.2.1:4433"
	const client = "192.0.2.2:4444"
	for _, tc := range []struct {
		host, peer string
		proto      []string
		want       string
		status     int
	}{
		{"localhost:5173", client, nil, "http://localhost:5173", 200},
		{"[::1]:8080", client, nil, "http://[::1]:8080", 200},
		{"Files.Example:443", proxy, []string{"https"}, "https://files.example", 200},
		{"drive.example.net:8443", proxy, []string{"https"}, "https://drive.example.net:8443", 200},
		{"files.example", client, []string{"https"}, "", 403},
		{"files.example", proxy, []string{"https", "http"}, "", 403},
		{"files.example", proxy, []string{"https,http"}, "", 403},
		{"files.example", proxy, nil, "", 403},
		{"foreign.example", client, nil, "", 403},
		{"user@files.example", proxy, []string{"https"}, "", 400},
		{"files.example:65536", proxy, []string{"https"}, "", 400},
		{"files.example/other", proxy, []string{"https"}, "", 400},
		{"a.example,b.example", proxy, []string{"https"}, "", 400},
	} {
		r := f.request("GET", "admin/settings", nil)
		r.Host, r.RemoteAddr = tc.host, tc.peer
		r.Header["X-Forwarded-Proto"] = tc.proto
		r.Header.Set("X-Forwarded-Host", "wrong.example")
		r.Header.Set("Forwarded", "host=wrong.example;proto=https")
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Errorf("%q from %s with %q: %d, want %d", tc.host, tc.peer, tc.proto, w.Code, tc.status)
		} else if tc.status == 200 {
			var result struct{ Callback string }
			check(json.Unmarshal(w.Body.Bytes(), &result))
			if result.Callback != tc.want+"/api/v1/oidc/callback" {
				t.Errorf("%s: unexpected callback %q", tc.host, result.Callback)
			}
		}
	}

	f.s.route("POST /api/v1/test-origin", func(w http.ResponseWriter, _ *http.Request, _ user) { w.WriteHeader(204) })
	for _, configured := range []string{"", "https://files.example, https://drive.example.net:8443/"} {
		f.s.Config.origins = publicOrigins(configured)
		for _, origin := range []string{"https://files.example", "https://drive.example.net:8443", "http://files.example"} {
			r := f.request("POST", "test-origin", nil)
			r.Host, r.RemoteAddr = "files.example", proxy
			r.Header.Set("X-Forwarded-Proto", "https")
			r.Header.Set("Origin", origin)
			w := httptest.NewRecorder()
			f.s.ServeHTTP(w, r)
			if origin == "https://files.example" && w.Code != 204 || origin != "https://files.example" && w.Code != 403 {
				t.Errorf("configured %q, origin %q: %d", configured, origin, w.Code)
			}
		}
	}
	f.origin = "http://unknown.example"
	f.call("GET", "admin/settings", nil, 403)
	f.origin = "http://drive.example.net:8443"
	var result struct{ Callback string }
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &result))
	if result.Callback != "https://drive.example.net:8443/api/v1/oidc/callback" {
		t.Fatal("explicit list did not match the correct origin")
	}
	f.s.Config.origins = publicOrigins("https://fixed.example/")
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &result))
	if result.Callback != "https://fixed.example/api/v1/oidc/callback" {
		t.Fatal("fixed origin override ignored")
	}
}

func TestShareOrigin(t *testing.T) {
	f := setup(t)
	f.origin = "https://files.example:9443"
	fid := strings.TrimPrefix(mediaFile(f, "example.txt", []byte("hello")), "files/")
	const password = "temporary password"
	_, path := f.shareLink(fid, password)
	f.cookie = ""
	out := f.call("POST", path, object{"password": password}, 200)
	cookies := out.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].Secure || cookies[0].Domain != "" || cookies[0].Name != "unlocked" {
		t.Fatal("expected a secure, host-only share cookie")
	}
}
