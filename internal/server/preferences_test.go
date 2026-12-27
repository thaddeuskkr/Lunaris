package server

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestAccountPreferences(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	memberID := f.post("admin/user", object{"name": "member", "password": "long member password"})
	f.cookie = ""
	f.call("PUT", "preferences/theme", "dark", 401)
	if strings.Contains(f.call("GET", "me", nil, 200).Body.String(), `"preferences"`) {
		t.Fatal("preferences exposed to signed out requests")
	}
	f.cookie = f.call("POST", "login", object{"name": "member", "password": "long member password"}, 200).Result().Cookies()[0].Value
	get := func() preferences {
		var me struct{ Preferences preferences }
		check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
		return me.Preferences
	}
	before := get()
	f.call("PUT", "preferences/theme", "invalid", 400)
	f.call("PUT", "preferences/theme", "dark", 200)
	f.call("PUT", "preferences/appearance", defaults().Appearance.Style, 404)
	f.call("PUT", "admin/settings", *f.s.settings.Load(), 403)
	// Simulate an existing installation with personal styles for both roles.
	run(f.s.db, `INSERT INTO preferences(uid,kind,value) SELECT id,'appearance','{"HeadingFont":"Inter","Background":"#222222"}' FROM users`)
	transfers := transferPreferences{0, 0, 4, 8, "replace", 86400}
	f.call("PUT", "preferences/transfers", transfers, 200)
	for _, bad := range []transferPreferences{{0, 0, 0, 3, "rename", 0}, {0, 0, 2, 5, "rename", 0}, {0, 0, 4, 3, "bad", 0}, {0, 0, 2, 3, "rename", -1}} {
		f.call("PUT", "preferences/transfers", bad, 400)
	}
	f.call("PUT", "preferences/transfers", object{"uid": "someone"}, 400)
	f.restart()
	p := get()
	if p.Theme != "dark" || p.Transfers != transfers {
		t.Fatalf("lost preferences %+v", p)
	}
	if len(f.s.rows("SELECT uid FROM preferences WHERE kind='appearance'")) != 0 {
		t.Fatal("legacy styles survived upgrade")
	}
	if len(f.s.rows("SELECT kind FROM preferences WHERE uid=?", memberID)) != 2 {
		t.Fatal("unrelated preferences changed")
	}
	var profile struct {
		Preferences map[string]json.RawMessage
		Appearance  Appearance
	}
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &profile))
	if _, found := profile.Preferences["appearance"]; found || profile.Appearance != f.s.settings.Load().Appearance {
		t.Fatal("account should receive only the server style")
	}
	f.cookie = admin
	f.call("PUT", "preferences/appearance", defaults().Appearance.Style, 404)
	if get() != before || f.s.settings.Load().Appearance.Background != "" {
		t.Fatal("changed another user's preferences or server appearance")
	}
}

func TestAdminPictures(t *testing.T) {
	f := setup(t)
	c := *f.s.settings.Load()
	c.OIDC.Issuer = "https://id.example/tenant"
	c.OIDC.Admin = []string{"admin"}
	f.s.settings.Store(&c)
	viewer := f.s.syncIdentity("viewer", oidcProfile{Name: "Viewer", Picture: "https://cdn.example/viewer"}, []string{"admin"})
	f.s.syncIdentity("one", oidcProfile{Name: "One", Picture: "https://id.example/one", Email: "one@example.org"}, nil)
	f.s.syncIdentity("two", oidcProfile{Name: "Two", Picture: "https://other.example/two"}, nil)
	f.s.syncIdentity("three", oidcProfile{Name: "Three", Picture: "https://cdn.example/three"}, nil)
	if strings.Contains(f.call("GET", "admin", nil, 200).Body.String(), `"picture"`) {
		t.Fatal("pictures should be opt-in")
	}
	const path = "admin?pictures=1"
	local := f.call("GET", path, nil, 200).Body.String()
	if !strings.Contains(local, "https://id.example/one") || strings.Contains(local, "cdn.example") ||
		strings.Contains(local, "other.example") || strings.Contains(local, "one@example.org") {
		t.Fatal("unexpected local administrator profile data")
	}
	run(f.s.db, "UPDATE sessions SET uid=? WHERE id=?", viewer, digest(f.cookie))
	directory := f.call("GET", path, nil, 200).Body.String()
	if !strings.Contains(directory, "https://cdn.example/viewer") || !strings.Contains(directory, "https://cdn.example/three") ||
		!strings.Contains(directory, "https://id.example/one") || strings.Contains(directory, "other.example") {
		t.Fatal("unexpected provider administrator profile data")
	}
	f.cookie = ""
	f.call("GET", path, nil, 401)
}

func TestDisplayClaims(t *testing.T) {
	claims := object{"preferred_username": "username", "name": "Full Name", "preferred_name": "Preferred", "picture": "https://img.example.com/photo?key=x", "email": "a@example.test"}
	p := readProfile("subject", claims)
	if p.Name != "Preferred" || p.Email != "a@example.test" || p.Username != "username" || pictureOrigin(p.Picture) != "https://img.example.com" {
		t.Fatal(p)
	}
	delete(claims, "preferred_name")
	if readProfile("subject", claims).Name != "Full Name" {
		t.Fatal("username took precedence")
	}
	delete(claims, "name")
	if readProfile("subject", claims).Name != "username" || readProfile("subject", nil).Name != "subject" {
		t.Fatal("lost fallback name")
	}
	for _, url := range []string{"javascript:alert(1)", "data:text/html,abc", "https://user:pass@evil.example/", "https://example.org;", "http://insecure.example.org/a", "//example.org/x"} {
		if pictureOrigin(url) != "" {
			t.Fatal("invalid picture origin", url)
		}
	}
}
