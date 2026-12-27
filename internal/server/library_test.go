package server

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestRecentBatches(t *testing.T) {
	f := setup(t)
	for i := range 101 {
		check(os.WriteFile(f.file(fmt.Sprintf("photo-%03d.jpg", i)), nil, 0600))
	}
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	ids := make([]string, len(page.Items))
	for i, it := range page.Items {
		ids[i] = it.ID
	}
	want := func(expected []string) {
		t.Helper()
		var result []struct{ Item item }
		check(json.Unmarshal(f.call("GET", "recent", nil, 200).Body.Bytes(), &result))
		got := make([]string, len(result))
		for i, row := range result {
			got[i] = row.Item.ID
		}
		if !slices.Equal(got, expected) {
			t.Fatalf("recent IDs %v, want %v", got, expected)
		}
	}
	f.call("POST", "recent", object{"ids": ids}, 400)
	f.call("POST", "recent", object{"ids": []string{}}, 400)
	f.call("POST", "recent", object{"id": ids[0], "ids": ids[:2]}, 400)
	f.call("POST", "recent", object{"ids": []string{ids[0], "missing"}}, 404)
	want(nil)
	f.call("POST", "recent", object{"ids": []string{ids[0], ids[1], ids[0]}}, 200)
	want(ids[:2])
	f.call("POST", "recent", object{"ids": ids[1:]}, 200)
	expected := slices.Clone(ids[1:])
	slices.Reverse(expected)
	want(expected)
}

func TestPersonalLibrary(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Jobs"), 0700))
	check(os.WriteFile(f.file("Jobs/Review.txt"), []byte("test"), 0600))
	var files struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=Jobs", nil, 200).Body.Bytes(), &files))
	fid := files.Items[0].ID
	userID := f.post("admin/user", object{"name": "reader", "password": "reader test password"})
	grant := func(rights int) {
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": userID, "rights": rights}, 200)
	}
	grant(List | Read)
	admin := f.cookie
	reader := f.call("POST", "login", object{"name": "reader", "password": "reader test password"}, 200).Result().Cookies()[0].Value
	f.cookie = reader
	id := f.post("collections", object{"name": "Drafts", "ids": []string{fid}})
	uri := "collections/" + id + "/items"
	f.call("POST", "collections", object{"name": "drafts"}, 409)
	f.call("POST", "collections", object{"name": "Test", "volume": f.vid, "search": object{"filters": object{"volume": "abc"}}}, 400)
	f.call("POST", "collections", object{"name": "Reviews", "volume": f.vid, "path": "Jobs", "search": object{"query": "Review"}}, 200)
	f.call("POST", "recent", object{"id": fid}, 200)
	f.cookie = admin
	f.call("GET", uri, nil, 404)
	f.call("DELETE", "collections/"+id, nil, 404)
	f.call("PUT", uri, object{"ids": []string{fid}}, 404)
	op := f.op("rename", "Jobs")
	op.Name = "Final"
	f.call("POST", "files", op, 200)
	f.restart()
	f.cookie = reader
	for _, route := range []string{uri, "recent", "collections"} {
		if got := f.call("GET", route, nil, 200).Body.String(); !strings.Contains(got, "Final") {
			t.Errorf("after rename %s: %s", route, got)
		}
	}
	f.cookie = admin
	grant(0)
	f.cookie = reader
	for _, route := range []string{uri, "recent", "collections"} {
		if got := f.call("GET", route, nil, 200).Body.String(); strings.Contains(got, "Final") {
			t.Errorf("revealed after revocation %s: %s", route, got)
		}
	}
	f.call("PUT", uri, object{"ids": []string{fid}}, 403)
	f.call("POST", "recent", object{"ids": []string{fid, fid}}, 403)
	f.call("DELETE", "collections/"+id, nil, 200)
	f.call("DELETE", "recent", nil, 200)
}
