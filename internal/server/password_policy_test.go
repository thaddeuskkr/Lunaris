package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestPasswordPolicySettings(t *testing.T) {
	f := setup(t)
	// Simulate both an upgraded database and a client that predates the policy.
	var legacy object
	check(json.Unmarshal([]byte(jsonText(f.s.settings.Load())), &legacy))
	delete(legacy, "PasswordPolicies")
	run(f.s.db, "UPDATE settings SET value=? WHERE key='runtime'", jsonText(legacy))
	f.restart()
	c := *f.s.settings.Load()
	if c.PasswordPolicies.Accounts != (PasswordPolicy{MinBytes: 12}) || c.PasswordPolicies.SharedLinks != c.PasswordPolicies.Accounts {
		t.Fatalf("unexpected upgraded policies: %+v", c.PasswordPolicies)
	}
	for _, min := range []int{0, 7, 73} {
		bad := c
		bad.PasswordPolicies.Accounts.MinBytes = min
		f.call("PUT", "admin/settings", bad, 400)
		bad = c
		bad.PasswordPolicies.SharedLinks.MinBytes = min
		f.call("PUT", "admin/settings", bad, 400)
	}
	c.PasswordPolicies.Accounts = PasswordPolicy{MinBytes: 8, Uppercase: true}
	c.PasswordPolicies.SharedLinks = PasswordPolicy{MinBytes: 18, Digit: true}
	f.call("PUT", "admin/settings", c, 200)
	f.call("PUT", "admin/settings", legacy, 409)
	legacy["Revision"] = f.s.settings.Load().Revision
	f.call("PUT", "admin/settings", legacy, 200)
	f.restart()
	var profile struct{ PasswordPolicies PasswordPolicies }
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &profile))
	if profile.PasswordPolicies != c.PasswordPolicies {
		t.Fatalf("policy lost after older client save or restart: %+v", profile.PasswordPolicies)
	}
	f.post("admin/user", object{"name": "reader", "password": "Abcdefgh"})
	admin := f.cookie
	f.cookie = f.call("POST", "login", object{"name": "reader", "password": "Abcdefgh"}, 200).Result().Cookies()[0].Value
	c = *f.s.settings.Load()
	c.PasswordPolicies.Accounts.MinBytes = 72
	f.call("PUT", "admin/settings", c, 403)
	f.cookie = admin
	f.call("PUT", "admin/settings", c, 200)
	for _, size := range []int{71, 73} {
		f.call("POST", "admin/user", object{"name": "long", "password": strings.Repeat("A", size)}, 400)
	}
	f.post("admin/user", object{"name": "long", "password": strings.Repeat("A", 72)})
}

func TestPasswordPolicyEnforcement(t *testing.T) {
	f := setup(t)
	const old = "a long test secret"
	uid := f.post("admin/user", object{"name": "reader", "password": old})
	check(os.WriteFile(f.file("note.txt"), []byte("test"), 0600))
	var listing struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &listing))
	fid := listing.Items[0].ID
	_, link := f.shareLink(fid, old)
	c := *f.s.settings.Load()
	c.PasswordPolicies.Accounts = PasswordPolicy{MinBytes: 14, Uppercase: true, Lowercase: true, Digit: true, Symbol: true}
	c.PasswordPolicies.SharedLinks = PasswordPolicy{MinBytes: 18, Digit: true}
	f.call("PUT", "admin/settings", c, 200)

	// Existing passwords still work, including after an unrelated account edit.
	f.call("POST", "admin/user", object{"id": uid, "name": "reader", "password": ""}, 200)
	f.call("POST", "login", object{"name": "reader", "password": old}, 200)
	f.call("POST", link, object{"password": old}, 200)
	for _, bad := range []string{"Abcdefghijk1!", "abcdefghijklm1!", "ABCDEFGHIJKLM1!", "Abcdefghijklm!", "Abcdefghijklm1 "} {
		f.call("POST", "admin/user", object{"name": "other", "password": bad}, 400)
	}
	f.call("POST", "admin/user", object{"id": uid, "name": "reader", "password": old}, 400)
	f.call("POST", "password", object{"current": old, "password": old}, 400)
	f.call("POST", "shares", object{"id": fid, "password": old}, 400)

	// Fourteen UTF-8 bytes with a non-ASCII capital letter, digit and symbol.
	const valid = "Äabcdefg٣€"
	f.call("POST", "admin/user", object{"id": uid, "name": "reader", "password": valid}, 200)
	// Neither policy substitutes for the other.
	const linkPassword = "a long password with 1 digit"
	f.call("POST", "shares", object{"id": fid, "password": valid}, 400)
	f.shareLink(fid, linkPassword)
	f.call("POST", "admin/user", object{"name": "other", "password": linkPassword}, 400)
	f.call("POST", "password", object{"current": old, "password": valid}, 200)
	f.call("POST", "login", object{"name": "admin", "password": valid}, 200)
}
