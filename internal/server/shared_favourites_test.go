package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

type testStar struct {
	Item  item
	Share struct {
		APIPath          string
		Locked, Download bool
	}
}

func readStars(f *fixture) []testStar {
	f.Helper()
	var list []testStar
	check(json.Unmarshal(f.call("GET", "favourites", nil, 200).Body.Bytes(), &list))
	return list
}

func TestSharedFavourites(t *testing.T) {
	f := setup(t)
	owner := f.cookie
	reader, cookie := f.testReader("reader")
	_, other := f.testReader("other")
	check(os.MkdirAll(f.file("Proofs/Set"), 0700))
	check(os.WriteFile(f.file("Proofs/Set/photo.jpg"), []byte("photo"), 0600))
	id := f.shareItem(f.vid, reader, directView)
	base := "direct-shares/" + id
	stars := base + "/browser/favourites"
	paths := object{"paths": []string{"", "Set", "Set/photo.jpg"}}
	f.cookie = cookie
	f.call("PUT", stars, object{"paths": []string{"Set", "../private"}}, 400)
	if len(readStars(f)) != 0 {
		t.Fatal("partial batch")
	}
	f.call("PUT", stars, paths, 200)
	f.call("PUT", stars, paths, 200)
	f.restart()
	if got := f.call("GET", base+"/browser/list", nil, 200).Body.String(); !strings.Contains(got, `"Favourite":true`) || !strings.Contains(got, `"favourite":true`) {
		t.Fatal(got)
	}
	if body := f.call("GET", "direct-shares", nil, 200).Body.String(); !strings.Contains(body, `"favourite":true`) {
		t.Fatal(body)
	}
	list := readStars(f)
	if len(list) != 3 {
		t.Fatal(list)
	}
	var bookmark string
	for _, row := range list {
		if row.Share.APIPath != "/"+base || !strings.HasPrefix(row.Item.ID, "shared:") {
			t.Fatal(row)
		}
		if !row.Item.Dir {
			bookmark = row.Item.ID
		}
	}
	locate := base + "/browser/locate?id=" + bookmark
	f.cookie = other
	if len(readStars(f)) != 0 {
		t.Fatal("other user received favourites")
	}
	f.call("PUT", stars, paths, 404)
	f.call("PUT", "favourites", object{"ids": []string{bookmark}, "remove": true}, 200)
	f.cookie = owner
	if len(readStars(f)) != 0 {
		t.Fatal("changes reached sender")
	}
	f.call("POST", "files", operation{Op: "rename", Volume: f.vid, Paths: []string{"Proofs/Set/photo.jpg"}, Name: "chosen.jpg"}, 200)
	f.cookie = cookie
	if data := f.call("GET", locate, nil, 200).Body.String(); !strings.Contains(data, "Set/chosen.jpg") {
		t.Fatal(data)
	}
	f.call("PUT", stars, object{"paths": []string{"Set"}, "remove": true}, 200)
	if len(readStars(f)) != 2 {
		t.Fatal("removal failed")
	}
	f.cookie = owner
	f.call("POST", "files", operation{Op: "move", Volume: f.vid, Paths: []string{"Proofs/Set/chosen.jpg"}, To: ""}, 200)
	f.cookie = cookie
	f.call("GET", locate, nil, 404)
	if len(readStars(f)) != 1 {
		t.Fatal("outside file visible")
	}
	f.cookie = owner
	f.call("PUT", base, object{"rights": directUpload}, 200)
	f.cookie = cookie
	f.call("PUT", stars, object{"paths": []string{""}}, 403)
	if len(readStars(f)) != 0 {
		t.Fatal("lost View still visible")
	}
}

func TestSavedPublicFavourite(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	_, reader := f.testReader("reader")
	_, other := f.testReader("other")
	check(os.Mkdir(f.file("source"), 0700))
	file := strings.TrimPrefix(mediaFile(f, "source/photo.jpg", taggedPhoto()), "files/")
	folder := strings.TrimPrefix(mediaFile(f, "source", nil), "files/")
	id, route := f.shareLink(folder, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestRead | guestReview}, 200)
	f.cookie = reader
	f.call("PUT", route+"/browser/favourites", object{"paths": []string{"photo.jpg"}}, 200)
	list := readStars(f)
	if len(list) != 1 || list[0].Share.Download {
		t.Fatal(list)
	}
	saved := strings.TrimPrefix(list[0].Share.APIPath, "/")
	if !strings.HasPrefix(saved, "public/saved-") {
		t.Fatal(saved)
	}
	body := f.call("GET", "favourites", nil, 200).Body.String()
	for _, private := range []string{file, folder, f.vid, id, route} {
		if strings.Contains(body, private) {
			t.Fatal(private, body)
		}
	}
	f.call("GET", saved+"/download?path=photo.jpg", nil, 403)
	f.call("GET", saved+"/browser/list", nil, 200)
	f.cookie = other
	f.call("GET", saved, nil, 404)
	f.cookie = ""
	f.call("GET", saved, nil, 404)
	f.cookie = admin
	if len(readStars(f)) != 0 {
		t.Fatal("review favourited for sender")
	}
	f.call("DELETE", "shares/"+id, nil, 200)
	f.cookie = reader
	f.call("GET", saved, nil, 404)
	if len(readStars(f)) != 0 {
		t.Fatal("revoked bookmark")
	}
}

func TestSharedFavouriteSelection(t *testing.T) {
	f := setup(t)
	_, cookie := f.testReader("viewer")
	var ids []string
	for _, dir := range []string{"private-one", "private-two"} {
		check(os.Mkdir(f.file(dir), 0700))
		ids = append(ids, strings.TrimPrefix(mediaFile(f, dir+"/same.txt", []byte(dir)), "files/"))
	}
	_, link := f.selectionLink(ids, "")
	f.cookie = cookie
	f.call("PUT", link+"/browser/favourites", object{"paths": []string{"private-two/same.txt"}}, 404)
	f.call("PUT", link+"/browser/favourites", object{"paths": []string{"same (2).txt"}}, 200)
	list := readStars(f)
	if len(list) != 1 || list[0].Item.Path != "same (2).txt" || list[0].Item.Name != "same (2).txt" {
		t.Fatal(list)
	}
	api := strings.TrimPrefix(list[0].Share.APIPath, "/") + "/browser/"
	if body := f.call("GET", api+"locate?id="+list[0].Item.ID, nil, 200).Body.String(); !strings.Contains(body, "same (2).txt") || strings.Contains(body, "private-") {
		t.Fatal(body)
	}
	f.call("PUT", "favourites", object{"ids": []string{list[0].Item.ID}, "remove": true}, 200)
	f.call("GET", api+"list", nil, 404)
	if len(readStars(f)) != 0 {
		t.Fatal("removed selection still visible")
	}
}

func TestSharedFavouriteLimit(t *testing.T) {
	f := setup(t)
	id := strings.TrimPrefix(mediaFile(f, "shared.txt", []byte("notes")), "files/")
	_, link := f.selectionLink([]string{id, strings.TrimPrefix(mediaFile(f, "other.txt", []byte("other")), "files/")}, "")
	// The same account may have ordinary drive entries and shared shortcuts.
	run(f.s.db, `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<499)
		INSERT INTO files(id,vid,path) SELECT 'f'||i,?,'existing-'||i FROM n`, f.vid)
	run(f.s.db, `INSERT INTO favourites(uid,fid,created) SELECT u.id,f.id,1 FROM users u,files f WHERE f.path LIKE 'existing-%'`)
	f.call("PUT", link+"/browser/favourites", object{"paths": []string{"shared.txt", "other.txt"}}, 409)
	if f.s.exists("SELECT 1 FROM shared_library WHERE kind='favourites'") {
		t.Fatal("over-limit batch partially saved")
	}
	f.call("PUT", link+"/browser/favourites", object{"paths": []string{"shared.txt"}}, 200)
	f.call("PUT", "favourites", object{"ids": []string{id}}, 409)
	f.call("PUT", link+"/browser/favourites", object{"paths": []string{"shared.txt"}, "remove": true}, 200)
	f.call("PUT", "favourites", object{"ids": []string{id}}, 200)
}
