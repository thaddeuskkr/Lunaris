package server

import (
	"encoding/json"
	"testing"
)

func TestAdminAccessDrafts(t *testing.T) {
	f := setup(t)
	uid := f.post("admin/user", object{"name": "Alice", "password": "a valid password"})
	grant := func(principal string, prior, rights, want int) {
		t.Helper()
		w := f.call("POST", "admin/grant", object{"id": f.vid, "principal": principal, "expectedRights": prior, "rights": rights}, want)
		if want == 200 {
			var ack struct {
				ID, Principal string
				Rights        int
			}
			check(json.Unmarshal(w.Body.Bytes(), &ack))
			if ack.ID != f.vid || ack.Principal != principal || ack.Rights != rights {
				t.Fatalf("unexpected grant receipt %+v", ack)
			}
		}
	}
	grant(uid, 0, Delete|Share, 200)
	grant(uid, 0, Delete|Share, 200)
	grant(uid, 0, Write, 409)
	grant("missing", 0, Write, 404)
	grant(uid, Delete|Share, 0, 200)
	if len(f.s.volumes(user{ID: uid})) != 0 {
		t.Fatal("revoked rights were retained")
	}
}

func TestAdminGroupMembershipChanges(t *testing.T) {
	f := setup(t)
	settings := *f.s.settings.Load()
	settings.DefaultStorageLimit = 500
	f.call("PUT", "admin/settings", settings, 200)
	var view struct{ DefaultStorageLimit int64 }
	check(json.Unmarshal(f.call("GET", "admin", nil, 200).Body.Bytes(), &view))
	if view.DefaultStorageLimit != 500 {
		t.Fatal(view)
	}

	uid := func(name string) string {
		return f.post("admin/user", object{"name": name, "password": "a valid password"})
	}
	a, b, c := uid("Alice"), uid("Bob"), uid("Claire")
	g := f.post("admin/group", object{"name": "Editors", "storageLimit": 200, "addMembers": []string{a, c}})
	f.post("admin/grant", object{"id": f.vid, "principal": g, "rights": Write | Share})
	h := f.post("admin/group", object{"name": "Readers", "storageLimit": 0, "addMembers": []string{a, b}})
	f.post("admin/grant", object{"id": f.vid, "principal": h, "rights": List | Read})
	f.post("admin/group", object{"id": g, "name": "Editors", "addMembers": []string{b}, "removeMembers": []string{a}})
	f.call("POST", "admin/group", object{"id": g, "name": "Editors", "addMembers": []string{a, "missing"}, "storageLimit": 10}, 409)
	f.call("POST", "admin/group", object{"id": g, "name": "Editors", "addMembers": []string{a}, "removeMembers": []string{a}}, 400)
	run(f.s.db, "INSERT INTO groups VALUES ('oidc','Group','issuer')")
	run(f.s.db, "INSERT INTO members VALUES (?, 'oidc')", a)
	f.call("POST", "admin/group", object{"id": "oidc", "name": "Group", "addMembers": []string{b}, "removeMembers": []string{a}}, 403)
	f.post("admin/group", object{"id": "oidc", "name": "Group", "storageLimit": 300})
	f.restart()
	verify := func(id string, rights int, limit int64) {
		t.Helper()
		vols := f.s.volumes(user{ID: id})
		if len(vols) != 1 || vols[0].Rights != rights || f.s.storageLimit(id) != limit {
			t.Fatalf("got %+v and %d for %s", vols, f.s.storageLimit(id), id)
		}
	}
	verify(a, List|Read, 300)
	verify(b, List|Read|Write|Share, 200)
	verify(c, Write|Share, 200)
	f.post("admin/user", object{"id": b, "name": "Bob", "groups": []string{g, h}, "storageLimit": 0})
	verify(b, List|Read|Write|Share, 0)
}
