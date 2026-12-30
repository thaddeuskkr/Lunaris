package server

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

func readLibrary(f *fixture, route string) []testStar {
	f.Helper()
	var list []testStar
	check(json.Unmarshal(f.call("GET", route, nil, 200).Body.Bytes(), &list))
	return list
}

func TestSharedLibrary(t *testing.T) {
	f := setup(t)
	owner := f.cookie
	reader, cookie := f.testReader("viewer")
	check(os.MkdirAll(f.file("Proofs/Print"), 0700))
	check(os.WriteFile(f.file("Proofs/Print/notes.txt"), []byte("private notes"), 0600))
	share := "direct-shares/" + f.shareItem(f.vid, reader, directView)
	recent, collections := share+"/browser/recent", share+"/browser/collections"
	others := f.post("collections", object{"name": "Owner"})
	f.cookie = cookie
	f.call("POST", collections, object{"id": others, "paths": []string{""}}, 404)
	f.call("POST", collections, object{"name": "Rejected", "paths": []string{"", "../hidden"}}, 400)
	f.call("POST", recent, object{"paths": []string{"", "missing"}}, 404)
	if len(readLibrary(f, "recent")) != 0 || f.s.exists("SELECT 1 FROM collections WHERE name='Rejected'") {
		t.Fatal("partial batch")
	}
	f.call("POST", recent, object{"paths": []string{"Print", "", "Print/notes.txt", "Print"}}, 200)
	id := f.post(collections, object{"name": "Review", "paths": []string{"", "Print"}})
	route := "collections/" + id + "/items"
	f.call("POST", collections, object{"id": id, "paths": []string{"Print", "Print/notes.txt"}}, 200)
	f.call("POST", collections, object{"name": "review", "paths": []string{""}}, 409)
	f.restart()
	list := readLibrary(f, "recent")
	if len(list) != 3 || list[0].Item.Path != "Print" || list[1].Item.Name != "notes.txt" || list[2].Item.Path != "" || list[0].Item.Favourite {
		t.Fatal(list)
	}
	members := readLibrary(f, route)
	if len(members) != 3 || len(readStars(f)) != 0 {
		t.Fatal(members)
	}
	f.call("DELETE", "recent/"+members[0].Item.ID, nil, 200)
	f.call("PUT", route, object{"ids": []string{list[0].Item.ID}, "remove": true}, 200)
	if len(readLibrary(f, "recent")) != 3 || len(readLibrary(f, route)) != 3 {
		t.Fatal("removal crossed lists")
	}
	f.call("PUT", route, object{"ids": []string{members[0].Item.ID}, "remove": true}, 200)
	f.call("DELETE", "recent/"+list[2].Item.ID, nil, 200)
	if len(readLibrary(f, route)) != 2 || len(readLibrary(f, "recent")) != 2 {
		t.Fatal("failed single removal")
	}
	f.cookie = owner
	if len(readLibrary(f, "recent")) != 0 {
		t.Fatal("sender received viewer history")
	}
	f.call("GET", route, nil, 404)
	f.call("POST", "files", operation{Op: "rename", Volume: f.vid, Paths: []string{"Proofs/Print"}, Name: "Final"}, 200)
	f.cookie = cookie
	if got := readLibrary(f, "recent"); got[1].Item.Path != "Final/notes.txt" {
		t.Fatal(got)
	}
	f.cookie = owner
	f.call("PUT", share, object{"rights": directUpload}, 200)
	f.cookie = cookie
	f.call("POST", collections, object{"id": id, "paths": []string{""}}, 403)
	f.call("POST", recent, object{"paths": []string{""}}, 403)
	if len(readLibrary(f, route)) != 0 || len(readLibrary(f, "recent")) != 0 {
		t.Fatal("revoked items still visible")
	}
}

func TestSharedLibraryPublic(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	_, cookie := f.testReader("reader")
	check(os.Mkdir(f.file("Proofs"), 0700))
	check(os.WriteFile(f.file("Proofs/note.txt"), []byte("ok"), 0600))
	fid := strings.TrimPrefix(mediaFile(f, "Proofs", nil), "files/")
	id, link := f.shareLink(fid, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestRead | guestReview}, 200)
	paths := object{"paths": []string{"note.txt"}}
	f.cookie = ""
	f.call("POST", link+"/browser/recent", paths, 401)
	f.cookie = cookie
	f.call("POST", link+"/browser/recent", paths, 200)
	collection := f.post(link+"/browser/collections", object{"name": "Choices", "paths": []string{"note.txt"}})
	route := "collections/" + collection + "/items"
	recent := readLibrary(f, "recent")[0]
	member := readLibrary(f, route)[0]
	if recent.Share.Download || member.Share.Download || recent.Item.ID == member.Item.ID {
		t.Fatal(recent, member)
	}
	saved := strings.TrimPrefix(recent.Share.APIPath, "/")
	fromCollection := strings.TrimPrefix(member.Share.APIPath, "/")
	f.call("POST", saved+"/browser/recent", paths, 200)
	f.call("GET", saved+"/browser/locate?id="+recent.Item.ID, nil, 200)
	f.call("GET", fromCollection+"/download?path=note.txt", nil, 403)
	f.cookie = admin
	if len(readLibrary(f, "recent")) != 0 {
		t.Fatal("review link recorded sender history")
	}
	f.call("GET", saved, nil, 404)
	f.call("GET", fromCollection, nil, 404)
	f.cookie = cookie
	f.call("DELETE", "recent", nil, 200)
	f.call("GET", saved, nil, 404)
	f.call("GET", fromCollection, nil, 200)
	f.call("POST", fromCollection+"/browser/recent", paths, 200)
	f.call("DELETE", "collections/"+collection, nil, 200)
	f.call("GET", fromCollection, nil, 404)
	if len(readLibrary(f, "recent")) != 1 {
		t.Fatal("deleting collection changed Recent")
	}
	f.cookie = admin
	f.call("DELETE", "shares/"+id, nil, 200)
	f.cookie = cookie
	if len(readLibrary(f, "recent")) != 0 {
		t.Fatal("revoked link in Recent")
	}
}

func TestSharedLibraryLimits(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Roll"), 0700))
	for i := range 100 {
		check(os.WriteFile(f.file(fmt.Sprintf("Roll/%d.txt", i)), nil, 0600))
	}
	fid := strings.TrimPrefix(mediaFile(f, "Roll", nil), "files/")
	id, link := f.shareLink(fid, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestRead}, 200)
	paths := make([]string, 100)
	for i := range paths {
		paths[i] = fmt.Sprintf("%d.txt", i)
	}
	add := func() { f.call("POST", link+"/browser/recent", object{"paths": paths}, 200) }
	add()
	f.call("POST", "recent", object{"id": fid}, 200)
	if got := readLibrary(f, "recent"); len(got) != 100 || got[0].Item.ID != fid || got[99].Item.Name != "1.txt" {
		t.Fatal("drive entry did not evict oldest shared item")
	}
	add()
	if got := readLibrary(f, "recent"); len(got) != 100 || got[99].Item.Name != "0.txt" || got[0].Item.Name != "99.txt" {
		t.Fatal("shared entry did not evict drive item")
	}
	smart := f.post("collections", object{"name": "Search", "search": object{"query": "txt"}, "volume": f.vid})
	endpoint := link + "/browser/collections"
	f.call("POST", endpoint, object{"id": smart, "paths": paths}, 404)
	collection := f.post("collections", object{"name": "Album"})
	run(f.s.db, `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<499)
        INSERT INTO files(id,vid,path) SELECT 'd'||i,?,'saved-'||i FROM n`, f.vid)
	run(f.s.db, `INSERT INTO collection_items(collection,fid,created) SELECT ?,id,1 FROM files WHERE path LIKE 'saved-%'`, collection)
	f.call("POST", endpoint, object{"id": collection, "paths": paths}, 409)
	f.call("POST", endpoint, object{"id": collection, "paths": paths[:1]}, 200)
	f.call("PUT", "collections/"+collection+"/items", object{"ids": []string{fid}}, 409)
}

func TestSharedLibraryUpgrade(t *testing.T) {
	f := setup(t)
	id := strings.TrimPrefix(mediaFile(f, "one.txt", []byte("hello")), "files/")
	share, link := f.shareLink(id, "")
	f.call("PUT", "shares/"+share, object{"permissions": guestRead}, 200)
	f.call("PUT", link+"/browser/favourites", object{"paths": []string{""}}, 200)
	old := readStars(f)[0]
	run(f.s.db, `CREATE TABLE shared_favourites AS SELECT id,uid,fid,direct,link,label,folder,created FROM shared_library`)
	run(f.s.db, "DROP TABLE shared_library")
	f.restart()
	f.restart()
	if got := readStars(f); len(got) != 1 || got[0].Item.ID != old.Item.ID || got[0].Share.APIPath != old.Share.APIPath {
		t.Fatal(got)
	}
	f.call("GET", strings.TrimPrefix(old.Share.APIPath, "/"), nil, 200)
}
