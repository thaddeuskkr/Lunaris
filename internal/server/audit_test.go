package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestAuditPrivacyAndAccess(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	actor := f.s.current(f.request("GET", "me", nil))
	home := f.s.openHome(actor.ID)
	check(os.WriteFile(home.Root.Name()+"/secret_name.txt", []byte("contents"), 0600))
	home.Root.Close()
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+home.ID, nil, 200).Body.Bytes(), &page))
	file := page.Items[0].ID
	f.call("GET", "files/"+file, nil, 200)
	id, link := f.shareLink(file, "")
	f.call("GET", link, nil, 200)
	f.call("GET", link+"/download", nil, 200)
	f.call("HEAD", link+"/download", nil, 200)
	var activity []struct{ Views, Downloads, LastActivity int64 }
	check(json.Unmarshal(f.call("GET", "shares", nil, 200).Body.Bytes(), &activity))
	if len(activity) != 1 || activity[0].Views != 1 || activity[0].Downloads != 1 || activity[0].LastActivity == 0 {
		t.Fatal(activity)
	}
	f.call("DELETE", "shares/"+id, nil, 200)
	if len(f.s.rows("SELECT 1 FROM share_activity")) != 0 {
		t.Error("activity outlived link")
	}
	op := f.op("rename", "secret_name.txt")
	op.Volume = home.ID
	op.Name = "secret_result.txt"
	f.call("POST", "files", op, 200)
	uid := f.post("admin/user", object{"name": "reader", "password": "strong password"})
	gid := f.post("admin/group", object{"name": "Writers", "addMembers": []string{uid}})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": gid, "rights": List | Read}, 200)
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": actor.ID, "rights": All}, 200)
	f.cookie = f.call("POST", "login", object{"name": "reader", "password": "strong password"}, 200).Result().Cookies()[0].Value
	f.call("GET", "admin/audit", nil, 403)
	f.call("GET", "access?volume="+home.ID, nil, 403)
	got := f.call("GET", "access?volume="+f.vid, nil, 200).Body.String()
	if !strings.Contains(got, "Writers") || strings.Contains(got, `"name":"`+actor.Name+`"`) || !strings.Contains(got, `"rights":3`) {
		t.Fatal(got)
	}
	f.cookie = admin
	f.restart()
	body := f.call("GET", "admin/audit", nil, 200).Body.String()
	for _, token := range []string{"secret_", "strong password", home.ID, link[7:], id} {
		if strings.Contains(body, token) {
			t.Fatal("unexpected private data in log")
		}
	}
	if !strings.Contains(body, "rename") || len(f.s.rows("SELECT * FROM audit_log WHERE action='rename' AND account=? AND target=''", actor.Name)) != 1 {
		t.Fatal("missing redacted rename")
	}
	for range 101 {
		f.s.audit(actor.ID, "audit-test", "")
	}
	var result struct {
		Items  []object
		Before string
	}
	check(json.Unmarshal(f.call("GET", "admin/audit?q=audit-test", nil, 200).Body.Bytes(), &result))
	if len(result.Items) != 100 || result.Before == "" {
		t.Fatal("missing cursor")
	}
	check(json.Unmarshal(f.call("GET", "admin/audit?q=audit-test&before="+result.Before, nil, 200).Body.Bytes(), &result))
	if len(result.Items) != 1 || result.Before != "" {
		t.Fatal("paging error")
	}
}
