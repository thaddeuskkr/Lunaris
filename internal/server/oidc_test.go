package server

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"golang.org/x/oauth2"
)

// Signed local provider exercises real discovery, authorization redirect, PKCE,
// token validation, account provisioning and replay rejection without a tenant.
func TestOIDCFlow(t *testing.T) {
	key, e := rsa.GenerateKey(rand.Reader, 2048)
	check(e)
	encode := base64.RawURLEncoding.EncodeToString
	segment := func(v object) string { b, e := json.Marshal(v); check(e); return encode(b) }
	var auth url.Values
	var mu sync.Mutex
	mux := http.NewServeMux()
	provider := httptest.NewServer(mux)
	defer provider.Close()
	issuer := provider.URL
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		respond(w, object{"issuer": issuer, "authorization_endpoint": issuer + "/auth", "token_endpoint": issuer + "/token", "jwks_uri": issuer + "/keys", "id_token_signing_alg_values_supported": []string{"RS256"}})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, r *http.Request) {
		respond(w, object{"keys": []object{{"kty": "RSA", "alg": "RS256", "kid": "local", "n": encode(key.N.Bytes()), "e": "AQAB"}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.FormValue("code") != "demo" || oauth2.S256ChallengeFromVerifier(r.FormValue("code_verifier")) != auth.Get("code_challenge") {
			t.Error("PKCE failed")
		}
		if r.FormValue("redirect_uri") != auth.Get("redirect_uri") {
			t.Error("token exchange changed the redirect URL")
		}
		signed := segment(object{"alg": "RS256", "kid": "local"}) + "." + segment(object{"iss": issuer, "sub": "abc", "aud": "lunaris", "iat": now(), "exp": now() + 60, "nonce": auth.Get("nonce"), "groups": []string{"operators"}, "preferred_username": "operator", "picture": "https://images.example/operator.jpg"})
		sum := sha256.Sum256([]byte(signed))
		sig, e := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
		check(e)
		respond(w, object{"access_token": "demo-token", "token_type": "Bearer", "id_token": signed + "." + encode(sig)})
	})
	dir := t.TempDir()
	t.Setenv("LUNARIS_DATA_DIR", dir+"/db")
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	t.Setenv("LUNARIS_STORAGE_BASE", "")
	s, e := New(fstest.MapFS{"index.html": {Data: []byte("<title>Lunaris</title>")}})
	check(e)
	defer s.Close()
	f := fixture{T: t, s: s, origin: "https://files.example"}
	testPolicy := defaults().OIDC
	testPolicy.Issuer, testPolicy.Client, testPolicy.Only = issuer, "lunaris", true
	testPolicy.Admin = []string{"operators"}
	testPolicy.Allowed = []string{"operators"}
	setAuth := func(values url.Values) {
		mu.Lock()
		auth = values
		mu.Unlock()
	}
	testProposedIdentity(&f, testPolicy, setAuth)
	f.call("POST", "setup", object{"token": s.SetupToken(), "volumes": []rootInput{{"Home", t.TempDir()}}, "oidc": object{"issuer": issuer, "client": "lunaris", "secret": "demo", "only": true, "admin": []string{"operators"}, "allowed": []string{"operators"}}}, 200)
	f.call("POST", "login", object{}, 403)
	dest := "/item/" + token()
	// Keep two logins pending at once against the same cached provider.
	start := func(browser fixture) func() {
		w := browser.call("GET", "oidc?return="+url.QueryEscape(dest), nil, 302)
		location, err := url.Parse(w.Header().Get("Location"))
		check(err)
		q := location.Query()
		if q.Get("redirect_uri") != browser.origin+"/api/v1/oidc/callback" || q.Get("nonce") == "" || q.Get("code_challenge_method") != "S256" {
			t.Fatal("bad authorization request")
		}
		r := browser.request("GET", "oidc/callback?code=demo&state="+q.Get("state"), nil)
		for _, cookie := range w.Result().Cookies() {
			if !cookie.Secure || cookie.Domain != "" {
				t.Fatal("expected secure host-only flow cookies")
			}
			r.AddCookie(cookie)
		}
		return func() {
			setAuth(q)
			wrong := r.Clone(r.Context())
			wrong.Host = "other.example"
			denied := httptest.NewRecorder()
			s.ServeHTTP(denied, wrong)
			if denied.Code != 403 || len(denied.Result().Cookies()) != 0 {
				t.Fatal("wrong domain accepted or consumed the login")
			}
			out := httptest.NewRecorder()
			s.ServeHTTP(out, r)
			if out.Code != 303 || out.Header().Get("Location") != dest {
				t.Fatal(out.Code, out.Body.String())
			}
			f.cookie = ""
			for _, c := range out.Result().Cookies() {
				if c.Name == "lunaris" && c.Secure && c.Domain == "" {
					f.cookie = c.Value
				}
			}
			if f.cookie == "" {
				t.Fatal("missing secure host-only session")
			}
			replay := httptest.NewRecorder()
			s.ServeHTTP(replay, r)
			if replay.Code != 403 {
				t.Fatal("state reused")
			}
		}
	}
	first := start(f)
	secondBrowser := f
	secondBrowser.origin = "https://drive.example.net:8443"
	second := start(secondBrowser)
	second()
	first()
	u := s.current(f.request("GET", "me", nil))
	if !u.Admin || u.Name != "operator" {
		t.Fatalf("wrong account %+v", u)
	}
	// The authenticated document can load the viewer's image. The same
	// route without a session must not retain the user's origin.
	for _, signedIn := range []bool{true, false} {
		req := httptest.NewRequest("GET", f.origin+"/", nil)
		if signedIn {
			req.AddCookie(&http.Cookie{Name: "lunaris", Value: f.cookie})
		}
		page := httptest.NewRecorder()
		s.ServeHTTP(page, req)
		policy := page.Header().Get("Content-Security-Policy")
		if page.Code != 200 || strings.Contains(policy, "https://images.example") != signedIn || strings.Contains(policy, issuer) != signedIn {
			t.Fatalf("unexpected profile picture policy for signed-in=%t: %s", signedIn, policy)
		}
	}
	home := f.home()
	private := canonical(t.TempDir())
	f.homeJob("admin/user", object{"id": u.ID, "name": u.Name, "admin": true, "personalBase": private,
		"expectedPersonalBase": s.personalBase(), "confirm": true}, "done")
	gid := s.rows("SELECT id FROM groups WHERE name='operators'")[0]["id"]
	f.post("admin/group", object{"id": gid, "name": "operators", "storageLimit": 123})
	f.usage(0, 123)
	s.syncIdentity("abc", oidcProfile{Name: "renamed"}, []string{"operators"})
	if f.home() != home || len(s.rows("SELECT 1 FROM home_locations WHERE uid=? AND base=? AND custom=1", u.ID, private)) != 1 {
		t.Fatal("OIDC identity lost its private drive or storage override")
	}
	f.usage(0, 123)
	// A display-only rename should work even while discovery is offline.
	redirect := f.call("GET", "oidc?return=//other.example", nil, 302)
	for _, cookie := range redirect.Result().Cookies() {
		if cookie.Name == "flow_destination" && cookie.Value != "/" {
			t.Fatal("accepted external destination")
		}
	}
	testProposedIdentity(&f, testPolicy, setAuth)
	provider.Close()
	settings := *s.settings.Load()
	settings.OIDC.Name = " Pocket ID "
	settings.OIDC.Secret = ""
	f.call("PUT", "admin/settings", settings, 200)
	f.call("GET", "admin/settings", nil, 200)
	if len(s.rows("SELECT 1 FROM flows")) != 1 || s.settings.Load().OIDC.Secret != "demo" {
		t.Fatal("provider rename disrupted pending login or secret")
	}
	f.cookie = ""
	var public struct{ ProviderName string }
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &public))
	if public.ProviderName != "Pocket ID" {
		t.Fatal("missing provider name")
	}
}
