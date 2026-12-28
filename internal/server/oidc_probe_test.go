package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// Reuse the signed provider in TestOIDCFlow both before setup and while a
// regular sign-in is pending. Tests may never touch any of these records.
func testProposedIdentity(f *fixture, policy Identity, setAuth func(url.Values)) {
	f.Helper()
	current := f.s.settings.Load()
	before := func() string {
		var rows []any
		for _, table := range []string{"users", "oidc_profiles", "sessions", "groups", "members", "flows", "settings"} {
			rows = append(rows, f.s.rows("SELECT * FROM "+table))
		}
		b, err := json.Marshal(rows)
		check(err)
		return string(b)
	}
	original := before()
	payload := object{}
	path := "admin/oidc-test"
	if current.Revision == 0 {
		path = "setup/oidc-test"
		f.call("POST", path, object{"token": "incorrect", "oidc": policy}, 403)
		payload["token"] = f.s.SetupToken()
	} else {
		f.call("POST", "setup/oidc-test", object{}, 409)
		f.call("POST", path, object{"oidc": policy}, 409)
		changed := policy
		changed.Client = "different"
		f.call("POST", path, object{"Revision": current.Revision, "OIDC": changed}, 400)
		payload["Revision"] = current.Revision
	}
	for _, tc := range []struct {
		allowed, admin, code, expected string
		status                         int
	}{
		{"operators", "operators", "demo", "Administrator access", 200},
		{"operators", "other", "demo", "Standard account", 200},
		{"other", "operators", "demo", "Access denied", 200},
		{"operators", "operators", "", "Sign-in test failed", 403},
	} {
		policy.Allowed = []string{tc.allowed}
		policy.Admin = []string{tc.admin}
		payload["oidc"] = policy
		start := f.call("POST", path, payload, 200)
		var result struct{ URL string }
		check(json.Unmarshal(start.Body.Bytes(), &result))
		dest, err := url.Parse(result.URL)
		check(err)
		q := dest.Query()
		if !strings.HasPrefix(q.Get("state"), "test-") || q.Get("redirect_uri") != f.origin+"/api/v1/oidc/callback" || q.Get("code_challenge_method") != "S256" || q.Get("nonce") == "" || q.Has("client_secret") {
			f.Fatal("invalid provider test redirect")
		}
		setAuth(q)
		callback := "oidc/callback?code=" + tc.code + "&state=" + q.Get("state")
		stranger := *f
		stranger.cookie = ""
		stranger.call("GET", callback, nil, 403)
		send := func(host string) *httptest.ResponseRecorder {
			req := f.request("GET", callback, nil)
			if host != "" {
				req.Host = host
			}
			for _, c := range start.Result().Cookies() {
				if c.Name != "setup_test" || !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Value == f.s.SetupToken() {
					f.Fatal("unexpected cookie in sign-in test")
				}
				req.AddCookie(c)
			}
			w := httptest.NewRecorder()
			f.s.ServeHTTP(w, req)
			return w
		}
		if send("other.example").Code != 403 {
			f.Fatal("sign-in test accepted a different domain")
		}
		out := send("")
		if out.Code != tc.status || !strings.Contains(out.Body.String(), tc.expected) || len(out.Result().Cookies()) != 0 || (out.Code == 200 && !strings.Contains(out.Body.String(), "<dd>operators</dd>")) {
			f.Fatalf("test result %d %s", out.Code, out.Body)
		}
		if send("").Code != 403 || original != before() || f.s.settings.Load() != current {
			f.Fatal("replayed test or changed live records during sign-in test")
		}
	}
}

func TestOIDCTestAuthorization(t *testing.T) {
	f := setup(t)
	f.post("admin/user", object{"name": "guest", "password": "guest-password"})
	f.cookie = ""
	f.call("POST", "admin/oidc-test", object{}, 401)
	f.cookie = f.call("POST", "login", object{"name": "guest", "password": "guest-password"}, 200).Result().Cookies()[0].Value
	f.call("POST", "admin/oidc-test", object{}, 403)
}
