package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestGuestReview(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	check(os.MkdirAll(f.file("private/Album/set"), 0700))
	folder := strings.TrimPrefix(mediaFile(f, "private/Album", nil), "files/")
	jpg := strings.TrimPrefix(mediaFile(f, "private/Album/set/Photo.jpg", taggedPhoto()), "files/")
	raw := strings.TrimPrefix(mediaFile(f, "private/Album/set/Photo.NEF", []byte("raw")), "files/")
	check(os.WriteFile(f.file("private/Album/set/new.txt"), []byte("file"), 0600))
	check(os.Symlink("Photo.jpg", f.file("private/Album/set/alias.jpg")))
	id, link := f.shareLink(folder, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestRead}, 200)
	// Simulate the pre-review schema and verify that migration grants nothing.
	run(f.s.db, "DROP TABLE share_permissions")
	run(f.s.db, strings.Replace(sharePermissionsSchema, "AND 31", "AND 15", 1))
	run(f.s.db, "INSERT INTO share_permissions VALUES(?,?)", id, guestRead)
	f.restart()
	f.call("PUT", "photos", object{"volume": f.vid, "ids": []string{jpg}, "flag": "pick", "addTags": []string{"Portfolio"}}, 200)
	f.cookie = ""
	put := link + "/markings?path=set/"
	edit := object{"flag": "reject", "colour": "blue", "addTags": []string{"Client", "client"}, "removeTags": []string{"portfolio"}}
	f.call("PUT", put+"Photo.jpg", edit, 403)
	if data := f.call("GET", link+"/files?path=set", nil, 200).Body.String(); strings.Contains(data, "Portfolio") || strings.Contains(data, "CanTag") {
		t.Fatal(data)
	}
	f.cookie = admin
	f.call("PUT", "shares/"+id, object{"permissions": guestRead | guestReview}, 200)
	f.cookie = ""
	for _, q := range []string{"set", "set/Photo.jpg"} {
		data := f.call("GET", link+"/files?path="+q, nil, 200).Body.String()
		if !strings.Contains(data, "Portfolio") || !strings.Contains(data, "pick") {
			t.Fatal(data)
		}
		for _, hidden := range []string{"private", jpg, raw, "Pair", "Embedded", "Night sky", "Captured"} {
			if strings.Contains(data, hidden) {
				t.Fatal(data)
			}
		}
	}
	f.call("GET", link+"/download?path=set/Photo.jpg", nil, 403)
	f.call("DELETE", link+"/file?path=set/Photo.jpg", nil, 403)
	f.call("PUT", link+"/file?name=test", []byte("no"), 403)
	f.call("PUT", put+"../Photo.jpg", edit, 400)
	f.call("PUT", put+"alias.jpg", edit, 403)
	f.call("PUT", link+"/markings?path=set", edit, 400)
	f.call("PUT", put+"Photo.jpg", object{"ids": []string{jpg}, "flag": "pick"}, 400)
	f.call("PUT", put+"Photo.jpg", object{"colour": "pink"}, 400)
	f.call("PUT", put+"new.txt", edit, 400)
	f.call("PUT", put+"new.txt", object{"colour": "red", "addTags": []string{"Brief"}}, 200)
	var changed map[string]fileMarks
	check(json.Unmarshal(f.call("PUT", put+"Photo.jpg", edit, 200).Body.Bytes(), &changed))
	if len(changed) != 2 || changed["set/Photo.NEF"].Colour != "blue" || changed["set/Photo.jpg"].Flag != "reject" {
		t.Fatal(changed)
	}
	f.restart()
	f.cookie = admin
	items, _, _ := photoPage(f, "path=private/Album/set")
	if len(items) != 3 {
		t.Fatal(items)
	}
	for _, it := range items {
		if it.Name == "new.txt" {
			if it.Marks.Colour != "red" || strings.Join(it.Marks.Tags, ",") != "Brief" {
				t.Fatal(it)
			}
		} else if it.Photo.Flag != "reject" || it.Photo.Colour != "blue" || strings.Join(it.Photo.Tags, ",") != "Client" {
			t.Fatal(it)
		}
	}
	f.call("PUT", "shares/"+id, object{"permissions": guestRead}, 200)
	f.call("PUT", put+"Photo.jpg", edit, 403)
	f.call("DELETE", "shares/"+id, nil, 200)
	f.call("PUT", put+"Photo.jpg", edit, 404)
}

func TestGuestReviewDriveRules(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	check(os.Mkdir(f.file("Album"), 0700))
	folder := strings.TrimPrefix(mediaFile(f, "Album", nil), "files/")
	mediaFile(f, "Album/frame.jpg", taggedPhoto())
	mediaFile(f, "Album/frame.dng", cameraSample(true))
	uid := f.post("admin/user", object{"name": "sender", "password": "long test password"})
	f.post("admin/grant", object{"id": f.vid, "principal": uid, "rights": List | Read | Share | Write})
	member := f.call("POST", "login", object{"name": "sender", "password": "long test password"}, 200).Result().Cookies()[0].Value
	f.cookie = member
	id, link := f.shareLink(folder, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestRead | guestReview}, 200)
	f.cookie = admin
	rules := driveRules{SharePhotoFlags: true, Folders: []folderRule{{uid, "Album/frame.dng", List | Read | Share}}}
	check(json.Unmarshal(f.call("PUT", "rules?volume="+f.vid, rules, 200).Body.Bytes(), &rules))
	put := link + "/markings?path=frame.jpg"
	// A signed-in visitor still acts under the link creator's permissions.
	f.call("PUT", put, object{"flag": "pick"}, 409)
	f.call("PUT", put, object{"flag": "pick", "sharedFlags": true}, 403)
	f.call("PUT", put, object{"addTags": []string{"Personal"}}, 200)
	rules.Folders[0].Rights = List | Read | Write
	check(json.Unmarshal(f.call("PUT", "rules?volume="+f.vid, rules, 200).Body.Bytes(), &rules))
	f.call("PUT", link+"/markings?path=frame.dng", object{"flag": "reject", "sharedFlags": true}, 403)
	data := f.call("PUT", put, object{"flag": "pick", "sharedFlags": true}, 200).Body.String()
	if strings.Contains(data, "dng") {
		t.Fatal("Unshared sibling disclosed", data)
	}
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List | Read}, 200)
	f.call("PUT", put, object{"colour": "green", "sharedFlags": true}, 403)
}
