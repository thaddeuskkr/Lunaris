package server

import (
	"context"
	"html/template"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

// The test shares the registered callback and validation with normal login,
// but never touches live login flows, identities, memberships or sessions.
type signInTest struct {
	provider        identityProvider
	policy          Identity
	revision        int64
	verifier, nonce string
	expires         int64
}

func (s *Server) oidcTestRoutes(login http.HandlerFunc) {
	var mu sync.Mutex
	pending := make(map[string]signInTest)
	begin := func(w http.ResponseWriter, r *http.Request, policy Identity, revision int64, browser string) {
		draft := defaults()
		draft.OIDC = policy
		validate(&draft)
		require(draft.OIDC.Issuer != "", 400, "Enter an issuer URL.")
		provider := s.discover(draft.OIDC).forRequest(r)
		issuer, err := url.Parse(draft.OIDC.Issuer)
		check(err)
		endpoint, err := url.Parse(provider.config.Endpoint.AuthURL)
		require(err == nil && endpoint.Hostname() != "" && endpoint.User == nil && (endpoint.Scheme == "https" || endpoint.Scheme == "http" && issuer.Scheme == "http" && endpoint.Hostname() == issuer.Hostname()), 400, "Check the provider authorization URL.")
		state, nonce, verifier := "test-"+token(), token(), oauth2.GenerateVerifier()
		key := flowKey(r, browser+state)
		mu.Lock()
		defer mu.Unlock()
		require(len(pending) < 32, 429, "Too many pending tests. Try again in ten minutes.")
		pending[key] = signInTest{provider, draft.OIDC, revision, verifier, nonce, now() + 600}
		time.AfterFunc(10*time.Minute, func() {
			mu.Lock()
			delete(pending, key)
			mu.Unlock()
		})
		respond(w, object{"url": provider.config.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier))})
	}
	s.route("POST /api/v1/admin/oidc-test", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		var in struct {
			Revision int64
			OIDC     Identity
		}
		decode(r, &in)
		current := s.settings.Load()
		require(current.Revision == in.Revision, 409, "Settings changed. Review the latest settings and test again.")
		in.OIDC.retainSecret(current.OIDC)
		begin(w, r, in.OIDC, in.Revision, session(r))
	})
	s.entryRoute("POST /api/v1/setup/oidc-test", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Token string
			OIDC  Identity
		}
		decode(r, &in)
		func() {
			s.settingsMu.Lock()
			defer s.settingsMu.Unlock()
			s.requireSetupToken(in.Token)
		}()
		// Bind a setup callback to this browser without retaining the setup
		// token or creating any kind of account session.
		browser := token()
		setCookie(w, r, "setup_test", browser, 600)
		begin(w, r, in.OIDC, 0, digest(browser))
	})
	s.entryRoute("GET /api/v1/oidc/callback", func(w http.ResponseWriter, r *http.Request) {
		state := r.URL.Query().Get("state")
		if !strings.HasPrefix(state, "test-") {
			login(w, r)
			return
		}
		// Consume one state for the initiating browser before exchanging any code.
		browser := session(r)
		if s.settings.Load().Revision == 0 {
			key := cookieValue(r, "setup_test")
			require(key != "", 403, "This sign-in test expired. Start a new test.")
			browser = digest(key)
		}
		key := flowKey(r, browser+state)
		mu.Lock()
		test, found := pending[key]
		delete(pending, key)
		mu.Unlock()
		require(found && test.expires > now() && (test.revision == 0 || s.current(r).Admin), 403, "This sign-in test expired. Start a new test.")
		require(test.revision == s.settings.Load().Revision, 409, "Settings changed. Review the latest settings and test again.")
		s.showSignInTest(w, r, test)
	})
}

var signInResult = template.Must(template.New("test").Parse(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign-in test</title>
<style>
:root{color-scheme:light dark;font:100%/1.55 system-ui,sans-serif}
main{margin:10vh auto;padding:1rem;max-width:30rem;overflow-wrap:anywhere}
h1{font-size:1.4rem}dt{font-weight:600}dd{margin:0 0 1rem}footer{border-top:1px solid #8886;padding-top:1rem}
</style>
<main>
<h1>{{.title}}</h1>
{{if .error}}<p>{{.error}}</p>{{else}}
<dl><dt>Allowed group matches</dt><dd>{{.allowed}}</dd>
<dt>Administrator group matches</dt><dd>{{.admins}}</dd></dl>
{{if .warning}}<p>{{.warning}}</p>{{end}}
{{end}}
<footer>No settings or accounts changed. Close this tab to return to your draft.</footer>
</main></html>`))

func (s *Server) showSignInTest(w http.ResponseWriter, r *http.Request, test signInTest) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	defer func() {
		if rec := recover(); rec != nil {
			f, ok := rec.(fault)
			if !ok {
				panic(rec)
			}
			w.WriteHeader(f.Code)
			_ = signInResult.Execute(w, object{"title": "Sign-in test failed", "error": f.Message})
		}
	}()
	code := r.URL.Query().Get("code")
	require(code != "" && r.URL.Query().Get("error") == "", 403, "The provider did not complete sign-in. Check your client and callback URL, then try again.")
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	o := test.policy
	sub, _, groups := test.provider.identify(ctx, o, code, test.verifier, test.nonce)
	require((test.revision == 0 || s.current(r).Admin) && s.settings.Load().Revision == test.revision, 403, "Sign in again and check your saved settings before retrying.")
	allowed := matchedGroups(o.Allowed, groups)
	admins := matchedGroups(o.Admin, groups)
	result := object{"title": "Sign-in test · Administrator access", "allowed": "None", "admins": "None"}
	if len(o.Allowed) == 0 {
		result["allowed"] = "All identities allowed"
	} else if len(allowed) > 0 {
		result["allowed"] = strings.Join(allowed, ", ")
	}
	if len(admins) > 0 {
		result["admins"] = strings.Join(admins, ", ")
	}
	switch {
	case s.exists("SELECT 1 FROM users WHERE subject=? AND disabled=1", o.Issuer+"\x00"+sub):
		result["title"] = "Sign-in test · Account disabled"
		result["warning"] = "This account is disabled in Lunaris."
	case len(o.Allowed) > 0 && len(allowed) == 0:
		result["title"] = "Sign-in test · Access denied"
		result["warning"] = "An allowed group is required, even for administrators."
	case len(admins) == 0:
		result["title"] = "Sign-in test · Standard account"
		result["warning"] = "Before disabling local sign-in, test an account that matches an administrator group."
	}
	_ = signInResult.Execute(w, result)
}
