package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAppPasswords(t *testing.T) {
	f := setup(t)
	type result struct{ ID, Password string }
	create := func(ro bool) result {
		var d result
		check(json.Unmarshal(f.call("POST", "devices", object{"label": "Work laptop", "volume": f.vid, "readonly": ro, "ttl": 100}, 200).Body.Bytes(), &d))
		if d.Password == "" || strings.Contains(f.call("GET", "devices", nil, 200).Body.String(), d.Password) {
			t.Fatal("credential exposure")
		}
		return d
	}
	read, write := create(true), create(false)
	call := func(d result, method, path string, body any, want int) string {
		r := f.request(method, path, body)
		r.Header.Set("Authorization", "Bearer "+d.Password)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s got %d, wanted %d %s", method, path, w.Code, want, w.Body.String())
		}
		return w.Body.String()
	}
	var me struct{ Volumes []volume }
	check(json.Unmarshal([]byte(call(read, "GET", "me", nil, 200)), &me))
	if len(me.Volumes) != 1 || me.Volumes[0].Rights != List|Read || me.Volumes[0].ID != f.vid {
		t.Fatal(me.Volumes)
	}
	// Newly registered operations stay session-only even inside a namespace
	// that also contains operations available to app passwords.
	f.s.route("GET /api/v1/files/{id}/test-session-only", func(w http.ResponseWriter, _ *http.Request, _ user) {
		w.WriteHeader(204)
	})
	f.call("GET", "files/example/test-session-only", nil, 204)
	call(write, "GET", "files/example/test-session-only", nil, 401)
	call(read, "HEAD", "files?volume="+f.vid, nil, 200)
	call(read, "POST", "files", f.op("create", "no"), 403)
	call(write, "POST", "files", f.op("create", "yes"), 200)
	call(write, "GET", "admin", nil, 401)
	call(write, "POST", "devices", object{"label": "next"}, 401)
	call(write, "GET", "sessions", nil, 401)
	call(write, "POST", "shares", nil, 401)
	var home string
	check(f.s.db.QueryRow("SELECT vid FROM homes").Scan(&home))
	call(write, "GET", "files?volume="+home, nil, 403)
	f.restart()
	call(write, "GET", "files?volume="+f.vid, nil, 200)
	f.call("DELETE", "devices/"+write.ID, nil, 200)
	call(write, "GET", "files?volume="+f.vid, nil, 401)
	run(f.s.db, "UPDATE app_passwords SET expires=1")
	call(read, "GET", "files?volume="+f.vid, nil, 401)
	fresh := create(false)
	f.call("POST", "password", object{"current": "a long test secret", "password": "a different secret"}, 200)
	call(fresh, "GET", "uploads", nil, 401)
}
