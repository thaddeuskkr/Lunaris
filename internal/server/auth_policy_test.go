package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRoutePolicy(t *testing.T) {
	f := setup(t)
	// An ordinary handler needs no knowledge of administrator permissions.
	f.s.storageRoute("GET /api/v1/admin/test-policy", func(w http.ResponseWriter, _ *http.Request, _ user) {
		w.WriteHeader(204)
	})
	f.call("GET", "admin/test-policy", nil, 204)
	run(f.s.db, "UPDATE users SET admin=0")
	f.call("GET", "admin/test-policy", nil, 403)
	f.cookie = ""
	f.call("GET", "admin/test-policy", nil, 401)
	f.call("GET", "me", nil, 200)

	defer func() {
		if cause, ok := recover().(string); !ok || !strings.Contains(cause, "register private API handlers") {
			t.Fatal("private API registration must require a session")
		}
	}()
	f.s.entryRoute("GET /api/v1/test-private", http.NotFound)
}

func TestRequestIdentity(t *testing.T) {
	f := setup(t)
	f.s.route("POST /api/v1/test-policy", func(w http.ResponseWriter, _ *http.Request, _ user) {
		w.WriteHeader(204)
	})
	for _, tc := range []struct {
		name   string
		header http.Header
		want   int
	}{
		{"native", nil, 204},
		{"browser", http.Header{"Origin": {f.s.Config.URL}, "Sec-Fetch-Site": {"same-origin"}}, 204},
		{"other origin", http.Header{"Origin": {"https://other.example"}}, 403},
		{"ambiguous origin", http.Header{"Origin": {f.s.Config.URL, f.s.Config.URL}}, 403},
		{"other site", http.Header{"Sec-Fetch-Site": {"cross-site"}}, 403},
		{"sibling origin", http.Header{"Sec-Fetch-Site": {"same-site"}}, 403},
		{"ambiguous metadata", http.Header{"Sec-Fetch-Site": {"same-origin", "none"}}, 403},
		{"ambiguous marker", http.Header{"X-Lunaris": {"1"}}, 403},
		{"empty authorization", http.Header{"Authorization": {""}}, 400},
		{"ambiguous authorization", http.Header{"Authorization": {"one", "two"}}, 400},
		{"ambiguous session", http.Header{"Cookie": {"lunaris=" + f.cookie}}, 401},
		{"different cookies", http.Header{"Cookie": {"unlocked=example"}}, 204},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := f.request("POST", "test-policy", nil)
			for name, values := range tc.header {
				for _, value := range values {
					r.Header.Add(name, value)
				}
			}
			w := httptest.NewRecorder()
			f.s.ServeHTTP(w, r)
			if w.Code != tc.want {
				t.Fatalf("got %d, want %d", w.Code, tc.want)
			}
		})
	}
}

func TestCredentialFreshness(t *testing.T) {
	f := setup(t)
	r := f.request("GET", "me", nil)
	id, key := f.s.current(r).ID, session(r)
	var old string
	check(f.s.db.QueryRow("SELECT password FROM users WHERE id=?", id).Scan(&old))
	reject := func(fn func()) {
		t.Helper()
		defer func() {
			if e, ok := recover().(fault); !ok || e.Code != 401 {
				t.Fatal("stale credentials must be refused")
			}
		}()
		fn()
	}

	// Advance the account between verification and the database write.
	next := password("a new test password")
	run(f.s.db, "UPDATE users SET password=? WHERE id=?", next, id)
	w := httptest.NewRecorder()
	reject(func() { f.s.issueSession(w, r, id, old) })
	if len(w.Result().Cookies()) != 0 || f.s.exists("SELECT 1 FROM sessions WHERE id<>?", key) {
		t.Fatal("issued a stale session")
	}
	reject(func() { f.s.replacePassword(id, key, old, next) })
	f.call("GET", "sessions", nil, 200)
	f.call("POST", "logout", nil, 200)
	reject(func() { f.s.replacePassword(id, key, next, old) })
	if !f.s.exists("SELECT 1 FROM users WHERE id=? AND password=?", id, next) {
		t.Fatal("a revoked session changed the password")
	}
}
