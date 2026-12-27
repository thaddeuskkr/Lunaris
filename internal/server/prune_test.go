package server

import (
	"encoding/json"
	"os"
	"testing"
)

func TestPrune(t *testing.T) {
	f := setup(t)
	f.call("POST", "files", f.op("mkdir", "folder"), 200)
	check(os.WriteFile(f.file("folder/example"), []byte("original"), 0600))
	listed := func(p string) object {
		var page struct{ Items []item }
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&versions=1&path="+p, nil, 200).Body.Bytes(), &page))
		if len(page.Items) != 1 || page.Items[0].Version == "" {
			t.Fatalf("expected a versioned item: %+v", page.Items)
		}
		it := page.Items[0]
		return object{"volume": f.vid, "id": it.ID, "path": it.Path, "version": it.Version}
	}
	dir := listed("")
	file := listed("folder")
	f.call("POST", "prune", dir, 409)
	check(os.WriteFile(f.file("folder/example"), []byte("different"), 0600))
	f.call("POST", "prune", file, 409)
	file = listed("folder")
	id := file["id"]
	file["id"] = token()
	f.call("POST", "prune", file, 409)
	file["id"] = id
	f.call("POST", "prune", object{"volume": f.vid, "path": "../escape", "id": id, "version": "changed"}, 400)
	admin := f.cookie
	uid := f.post("admin/user", object{"name": "reader", "password": "a long reader password"})
	f.call("POST", "admin/grant", object{"principal": uid, "id": f.vid, "rights": List | Read}, 200)
	f.cookie = f.call("POST", "login", object{"name": "reader", "password": "a long reader password"}, 200).Result().Cookies()[0].Value
	f.call("POST", "prune", file, 403)
	f.cookie = admin
	data, e := os.ReadFile(f.file("folder/example"))
	check(e)
	if string(data) != "different" {
		t.Fatal("stale or unauthorised prune changed file")
	}
	f.call("POST", "prune", file, 200)
	f.call("GET", "files/"+id.(string), nil, 404)
	check(os.Symlink("../example", f.file("folder/link")))
	f.call("POST", "prune", dir, 409)
	check(os.Remove(f.file("folder/link")))
	f.call("POST", "prune", dir, 200)
	if _, err := os.Stat(f.file("folder")); !os.IsNotExist(err) {
		t.Fatal("empty folder not removed")
	}
}
