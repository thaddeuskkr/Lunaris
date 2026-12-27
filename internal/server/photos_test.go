package server

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
)

func photoPage(f *fixture, q string) ([]item, string, int) {
	f.Helper()
	var page struct {
		Items  []item
		Cursor string
		Total  int
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&"+q, nil, 200).Body.Bytes(), &page))
	return page.Items, page.Cursor, page.Total
}

func selectionOptions(f *fixture, q string) photoOptions {
	f.Helper()
	var options photoOptions
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&photoSelect=options&"+q, nil, 200).Body.Bytes(), &options))
	return options
}

func taggedPhoto() []byte {
	xmp := []byte("http://ns.adobe.com/xap/1.0/\x00" + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:subject><rdf:Bag><rdf:li>Night sky</rdf:li><rdf:li>ARCHIVE</rdf:li></rdf:Bag></dc:subject><dc:description><rdf:Bag><rdf:li>Private note</rdf:li></rdf:Bag></dc:description></rdf:Description></rdf:RDF>`)
	iptc := []byte("Photoshop 3.0\x008BIM\x04\x04\x00\x00\x00\x00\x00\x17\x1c\x02\x19\x00\x06Travel\x1c\x02\x19\x00\x07Archive\x00")
	b := []byte{255, 216}
	for _, r := range []struct {
		marker byte
		data   []byte
	}{{225, xmp}, {237, iptc}} {
		b = append(b, 255, r.marker)
		b = binary.BigEndian.AppendUint16(b, uint16(len(r.data)+2))
		b = append(b, r.data...)
	}
	return append(b, cameraSample(false)[2:]...)
}

func TestPhotoPairsAndTags(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Album"), 0700))
	jpg := strings.TrimPrefix(mediaFile(f, "Album/City.JPEG", taggedPhoto()), "files/")
	raw := strings.TrimPrefix(mediaFile(f, "Album/city.NEF", []byte("original")), "files/")
	mediaFile(f, "Album/lone.RAW", []byte("no partner"))
	mediaFile(f, "Album/lone.jpg", nil)
	check(os.Symlink("City.JPEG", f.file("Album/lone.jpg")))
	mediaFile(f, "Album/multi.jpg", nil)
	for _, n := range []string{"multi.jpg", "multi.ARW", "multi.DNG"} {
		check(os.WriteFile(f.file("Album/"+n), nil, 0600))
	}
	check(os.WriteFile(f.file("city.cr3"), nil, 0600))
	page, _, total := photoPage(f, "path=Album&hideRaw=1")
	if total != 5 || len(page) != 5 || page[0].ID != jpg || page[0].Photo.Pair == nil || page[0].Photo.Pair.ID != raw {
		t.Fatalf("pairs: %+v", page)
	}
	if f.call("GET", "files/"+raw, nil, 200).Body.String() != "original" {
		t.Fatal("RAW not downloadable")
	}
	for _, bad := range []object{{"flag": "both"}, {"colour": "cyan"}, {"addTags": []string{"  "}}, {"addTags": []string{"a\nb"}}, {"addTags": []string{strings.Repeat("x", 81)}}, {"sharedTags": true, "addTags": []string{"x"}}} {
		bad["volume"], bad["ids"] = f.vid, []string{jpg}
		status := 400
		if bad["sharedTags"] != nil {
			status = 409
		}
		f.call("PUT", "photos", bad, status)
	}
	f.call("PUT", "photos", object{"volume": f.vid, "ids": []string{raw, jpg}, "flag": "pick", "colour": "blue", "addTags": []string{" Portfolio ", "portfolio", "Étoile"}}, 200)
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='Album/City.JPEG' AND content<>''", f.vid)
	for _, filter := range []string{"flag=pick&colour=blue&tag=étoile", "tag=travel", "tag=night+sky&kind=file", "q=city&colour=blue", "ext=nef&tag=portfolio"} {
		page, _, n := photoPage(f, "path=Album&"+filter)
		if n < 1 || n > 2 || len(page[0].Photo.Tags) != 2 || strings.Join(page[0].Photo.Embedded, ",") != "Night sky,ARCHIVE,Travel" {
			t.Fatalf("%s %+v", filter, page)
		}
	}
	f.call("PUT", "photos", object{"volume": f.vid, "ids": []string{jpg}, "addTags": []string{"travel"}}, 200)
	// The same tag in the file and the custom set counts only once per item.
	for _, tc := range []struct {
		query string
		want  int
	}{
		{"", 0}, {"path=Album", 2}, {"path=Album&hideRaw=1", 1},
		{"q=city", 2}, {"ext=JPEG&flag=pick", 1}, {"flag=reject", 0},
	} {
		options := selectionOptions(f, tc.query)
		if options.Tags["travel"] != tc.want || options.Flags["pick"] != tc.want || options.Colours["blue"] != tc.want {
			t.Fatalf("options for %q: %+v", tc.query, options)
		}
		for _, clause := range []string{"tag&value=TRAVEL", "tag&value=Night+sky", "tag&value=E%CC%81TOILE", "colour&value=blue", "flag&value=pick"} {
			if _, _, count := photoPage(f, tc.query+"&photoSelect="+clause); count != tc.want {
				t.Fatalf("selection for %q %q: %d", tc.query, clause, count)
			}
		}
	}
	if _, _, count := photoPage(f, "tag=night&photoSelect=tag&value=night"); count != 0 {
		t.Fatal("partial tag selected")
	}
	for _, bad := range []string{"bad", "tag&value=", "colour&value=cyan", "flag&value=both", "options&dirs=1"} {
		f.call("GET", "files?volume="+f.vid+"&photoSelect="+bad, nil, 400)
	}
	if _, _, n := photoPage(f, "tag=private"); n != 0 {
		t.Fatal("non-keyword entered index")
	}
	f.restart()
	page, _, n := photoPage(f, "hideRaw=1&flag=pick&tag=portfolio")
	if n != 1 || page[0].ID != jpg {
		t.Fatal(page)
	}
	f.call("PUT", "photos", object{"volume": f.vid, "ids": []string{raw}, "flag": "", "colour": "", "removeTags": []string{"PORTFOLIO"}}, 200)
	if _, _, n := photoPage(f, "flag=unflagged&tag=portfolio"); n != 0 {
		t.Fatal("remove tag")
	}
	f.call("POST", "files", operation{Op: "rename", Volume: f.vid, Paths: []string{"Album/City.JPEG"}, Name: "new.jpg"}, 200)
	page, _, n = photoPage(f, "tag=étoile&hideRaw=1")
	if n != 2 || page[0].Photo.Pair != nil || page[1].Photo.Pair != nil || page[0].Photo.Flag != "" || page[1].Photo.Colour != "" {
		t.Fatal("unpair", page)
	}
	f.call("POST", "files", f.op("delete", "Album/new.jpg"), 200)
	if _, e := os.Stat(f.file("Album/city.NEF")); e != nil {
		t.Fatal("JPEG delete removed original")
	}
	if len(f.s.rows("SELECT 1 FROM photo_marks WHERE fid=?", jpg)) > 0 {
		t.Fatal("orphaned edits")
	}
}

func TestFileMarkings(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Docs"), 0700))
	folder := strings.TrimPrefix(mediaFile(f, "Docs", nil), "files/")
	var ids []string
	for _, name := range []string{"Docs/Notes.txt", "Docs/brief.pdf", "Docs/music.mp3", "Docs/clip.mp4", "Docs/README", "frame.jpg"} {
		ids = append(ids, strings.TrimPrefix(mediaFile(f, name, []byte("sample")), "files/"))
	}
	mark := func(targets []string, change object, status int) {
		change["volume"], change["ids"] = f.vid, targets
		f.call("PUT", "photos", change, status)
	}
	mark(ids, object{"colour": "green", "addTags": []string{"Brief", "brief"}}, 200)
	mark(ids, object{"flag": "pick", "colour": "red"}, 400)
	mark([]string{ids[0], folder}, object{"removeTags": []string{"brief"}}, 400)
	o := selectionOptions(f, "path=Docs")
	if len(o.Flags) != 0 || o.Colours["green"] != 5 || o.Tags["Brief"] != 5 {
		t.Fatal("wrong non-photo choices", o)
	}
	o = selectionOptions(f, "tag=brief")
	if o.Flags["unflagged"] != 1 || o.Tags["Brief"] != 6 || o.Colours["green"] != 6 {
		t.Fatal("wrong mixed choices", o)
	}
	for query, want := range map[string]int{
		"flag=unflagged": 1, "path=Docs&photoSelect=flag&value=unflagged": 0,
		"tag=bri&colour=green": 6, "path=Docs&photoSelect=tag&value=BRIEF": 5,
		"path=Docs&photoSelect=colour&value=green": 5, "photoSelect=colour&value=green": 1,
	} {
		if _, _, n := photoPage(f, query); n != want {
			t.Fatalf("%s: got %d, want %d", query, n, want)
		}
	}
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='Docs/Notes.txt' AND content<>''", f.vid)
	if page, _, n := photoPage(f, "ext=txt&tag=BRIEF"); n != 1 || page[0].Photo != nil || page[0].Marks == nil || page[0].Marks.CanFlag || !page[0].Marks.CanColour || !page[0].Marks.CanTag {
		t.Fatal("wrong indexed file markings", page)
	}
	mark(ids, object{"colour": "", "removeTags": []string{"BRIEF"}}, 200)
	if o := selectionOptions(f, "path=Docs"); len(o.Colours)+len(o.Tags) != 0 {
		t.Fatal("failed to clear markings", o)
	}

	admin := f.cookie
	uid := f.post("admin/user", object{"name": "reader", "password": "read only password"})
	grant := func(rights int) {
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": rights}, 200)
	}
	grant(List | Read)
	mark(ids[:1], object{"addTags": []string{"private"}}, 200)
	f.call("PUT", "rules?volume="+f.vid, driveRules{SharePhotoFlags: true}, 200)
	mark(ids[:1], object{"colour": "red"}, 409)
	mark(ids[:1], object{"colour": "blue", "sharedFlags": true}, 200)
	reader := f.call("POST", "login", object{"name": "reader", "password": "read only password"}, 200).Result().Cookies()[0].Value
	f.cookie = reader
	mark(ids[:1], object{"colour": "red", "sharedFlags": true, "addTags": []string{"denied"}}, 403)
	mark(ids[:1], object{"addTags": []string{"mine"}}, 200)
	if o := selectionOptions(f, "path=Docs"); len(o.Tags) != 1 || o.Tags["mine"] != 1 || o.Colours["blue"] != 1 {
		t.Fatal("incorrect visibility", o)
	}
	f.cookie = admin
	grant(List)
	f.cookie = reader
	if page, _, _ := photoPage(f, "path=Docs"); page[0].Marks != nil {
		t.Fatal("list-only user received markings")
	}
	mark(ids[:1], object{"colour": "red", "sharedFlags": true}, 403)
}

func TestPhotoScopes(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	id := strings.TrimPrefix(mediaFile(f, "frame.jpeg", []byte("sample")), "files/")
	mark := func(update object, status int) {
		update["volume"], update["ids"] = f.vid, []string{id}
		f.call("PUT", "photos", update, status)
	}
	mark(object{"flag": "pick", "addTags": []string{"private"}}, 200)
	uid := f.post("admin/user", object{"name": "reader", "password": "read only password"})
	grant := func(rights int) {
		f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": rights}, 200)
	}
	grant(List | Read)
	reader := f.call("POST", "login", object{"name": "reader", "password": "read only password"}, 200).Result().Cookies()[0].Value
	f.cookie = reader
	if _, _, n := photoPage(f, "tag=private"); n != 0 {
		t.Fatal("personal tag exposed")
	}
	mark(object{"flag": "reject", "addTags": []string{"mine"}}, 200)
	rules := driveRules{}
	mode := func(flags, tags bool) {
		f.cookie = admin
		rules.SharePhotoFlags, rules.SharePhotoTags = flags, tags
		check(json.Unmarshal(f.call("PUT", "rules?volume="+f.vid, rules, 200).Body.Bytes(), &rules))
	}
	mode(true, false)
	mark(object{"flag": "pick"}, 409)
	mark(object{"flag": "pick", "sharedFlags": true}, 200)
	f.cookie = reader
	mark(object{"sharedFlags": true, "flag": "reject", "addTags": []string{"denied"}}, 403)
	if _, _, n := photoPage(f, "flag=pick&tag=mine"); n != 1 {
		t.Fatal("mixed scopes")
	}
	options := selectionOptions(f, "")
	if options.Flags["pick"] != 1 || options.Tags["mine"] != 1 || len(options.Tags) != 1 {
		t.Fatal("incorrect shared flag or private tag counts", options)
	}
	if _, _, n := photoPage(f, "tag=denied"); n != 0 {
		t.Fatal("partial mutation")
	}
	mode(false, true)
	if _, _, n := photoPage(f, "tag=private"); n != 0 {
		t.Fatal("published a private tag")
	}
	mark(object{"sharedTags": true, "addTags": []string{"public"}}, 200)
	f.cookie = reader
	mark(object{"sharedTags": true, "removeTags": []string{"public"}}, 403)
	if _, _, n := photoPage(f, "flag=reject&tag=public"); n != 1 {
		t.Fatal("shared tags and private flags")
	}
	mode(false, false)
	if _, _, n := photoPage(f, "tag=private"); n != 1 {
		t.Fatal("private edits lost")
	}
	grant(List)
	f.cookie = reader
	if items, _, _ := photoPage(f, "sort=captured"); items[0].Photo != nil || items[0].Captured != "" {
		t.Fatal("list only data leak")
	}
	f.call("GET", "files?volume="+f.vid+"&tag=mine", nil, 403)
	f.call("GET", "files?volume="+f.vid+"&photoSelect=options", nil, 403)
	f.call("GET", "files?volume="+f.vid+"&photoSelect=flag&value=unflagged", nil, 403)
	mark(object{"flag": "pick"}, 403)
}

func TestPhotoSelectionTagLimit(t *testing.T) {
	choices := newPhotoSelection("options", "")
	for i := range 201 {
		choices.include(item{Marks: &fileMarks{Tags: []string{fmt.Sprintf("Tag %d", i)}}})
	}
	choices.include(item{Photo: &fileMarks{Tags: []string{"TAG 0"}, Embedded: []string{"tag 0"}}})
	if o := choices.options; !o.MoreTags || len(o.Tags) != 200 || o.Tags["Tag 0"] != 2 {
		t.Fatal("suggestion limit changed tag counts")
	}
	if !newPhotoSelection("tag", "TAG 200").include(item{Photo: &fileMarks{Embedded: []string{"Tag 200"}}}) {
		t.Fatal("exact match unavailable beyond suggestion limit")
	}
}

func TestPhotoCapturePaging(t *testing.T) {
	f := setup(t)
	sample := cameraSample(false)
	for i := range 206 {
		date := fmt.Sprintf("2026:06:%02d 01:00:00", 1+i%20)
		check(os.WriteFile(f.file(fmt.Sprintf("%03d.jpg", i)), bytes.Replace(sample, []byte("2026:06:15 15:56:32"), []byte(date), 1), 0600))
	}
	check(os.WriteFile(f.file("000.raf"), nil, 0600))
	check(os.WriteFile(f.file("no-date.jpg"), nil, 0600))
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND metadata<>'' GROUP BY vid HAVING count(*)=208", f.vid)
	if n := selectionOptions(f, "hideRaw=1").Flags["unflagged"]; n != 207 {
		t.Fatal("incomplete photo choices", n)
	}
	const match = "hideRaw=1&photoSelect=flag&value=unflagged"
	first, next, total := photoPage(f, match)
	second, end, _ := photoPage(f, match+"&cursor="+url.QueryEscape(next))
	if total != 207 || len(first) != 200 || len(second) != 7 || next == "" || end != "" {
		t.Fatal("incomplete photo selection", total, len(first), len(second))
	}
	for _, extra := range []string{"", "kind=file&"} {
		for _, descending := range []bool{true, false} {
			q := extra + "sort=captured&hideRaw=1"
			if descending {
				q += "&desc=1"
			}
			a, cursor, n := photoPage(f, q)
			if len(a) != 200 || n != 207 || cursor == "" {
				t.Fatal(len(a), n)
			}
			b, cursor, n := photoPage(f, q+"&cursor="+url.QueryEscape(cursor))
			if len(b) != 7 || n != 207 || cursor != "" || b[6].Name != "no-date.jpg" {
				t.Fatal("cursor", b)
			}
			seen := map[string]bool{}
			all := append(a, b...)
			for i, it := range all {
				if seen[it.ID] || i < 206 && it.Captured == "" {
					t.Fatal("missing or repeated", it)
				}
				if i > 0 && i < 206 && it.Captured != all[i-1].Captured && (it.Captured > all[i-1].Captured) == descending {
					t.Fatal("date order", it)
				}
				seen[it.ID] = true
			}
		}
	}
}

func TestPhotoAccessAndUpgrade(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	check(os.Mkdir(f.file("Shoot"), 0700))
	folder := strings.TrimPrefix(mediaFile(f, "Shoot", nil), "files/")
	jpg := strings.TrimPrefix(mediaFile(f, "Shoot/Frame.jpg", taggedPhoto()), "files/")
	raw := strings.TrimPrefix(mediaFile(f, "Shoot/frame.DNG", cameraSample(true)), "files/")
	uid := f.post("admin/user", object{"name": "editor", "password": "editor password"})
	f.post("admin/grant", object{"id": f.vid, "principal": uid, "rights": List | Read | Write})
	rules := driveRules{SharePhotoFlags: true, SharePhotoTags: true, Folders: []folderRule{{uid, "Shoot/frame.DNG", List | Read}}}
	endpoint := "rules?volume=" + f.vid
	check(json.Unmarshal(f.call("PUT", endpoint, rules, 200).Body.Bytes(), &rules))
	update := object{"volume": f.vid, "ids": []string{jpg}, "sharedFlags": true, "sharedTags": true, "flag": "reject", "addTags": []string{"Workshop"}}
	f.call("PUT", "photos", update, 200)
	id, link := f.shareLink(folder, "")
	f.call("PUT", "shares/"+id, object{"permissions": guestRead}, 200)
	f.cookie = ""
	body := f.call("GET", link+"/files?hideRaw=1&tag=Workshop&sort=captured", nil, 200).Body.String()
	if strings.Contains(body, "Photo") || strings.Contains(body, "Workshop") || !strings.Contains(body, "frame.DNG") {
		t.Fatal("photo information in guest listing", body)
	}
	reader := f.call("POST", "login", object{"name": "editor", "password": "editor password"}, 200).Result().Cookies()[0].Value
	f.cookie = reader
	f.call("PUT", "photos", update, 403)
	page, _, n := photoPage(f, "tag=workshop&hideRaw=1")
	if n != 1 || page[0].Photo.CanFlag || page[0].Photo.CanTag {
		t.Fatal("pair must respect both files' access")
	}
	f.cookie = admin
	rules.Folders[0].Rights = 0
	f.call("PUT", endpoint, rules, 200)
	f.cookie = reader
	page, _, n = photoPage(f, "path=Shoot&hideRaw=1")
	if n != 1 || page[0].Photo.Pair != nil {
		t.Fatal("restricted RAW disclosed")
	}
	if o := selectionOptions(f, "path=Shoot"); o.Tags["Workshop"] != 1 || o.Flags["reject"] != 1 {
		t.Fatal("restricted RAW affected counts", o)
	}
	if _, _, n := photoPage(f, "path=Shoot&photoSelect=flag&value=reject"); n != 1 {
		t.Fatal("restricted RAW selected")
	}
	f.call("GET", "files/"+raw, nil, 403)
	f.call("PUT", "photos", object{"volume": f.vid, "ids": []string{jpg, raw}, "sharedFlags": true, "flag": "pick"}, 403)
	if _, _, n := photoPage(f, "flag=pick"); n != 0 {
		t.Fatal("partial write on revoked access")
	}
	f.cookie = admin
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='Shoot/Frame.jpg' AND content<>''", f.vid)
	// Emulate an older inventory and check the background metadata pass.
	run(f.s.db, "DELETE FROM settings WHERE key='photo_tags'")
	run(f.s.db, "UPDATE file_index SET metadata='{}',tags='',verified=42 WHERE vid=? AND path='Shoot/Frame.jpg'", f.vid)
	f.restart()
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='Shoot/Frame.jpg' AND tags LIKE '%night sky%'", f.vid)
	if len(f.s.rows("SELECT 1 FROM file_index WHERE vid=? AND path='Shoot/Frame.jpg' AND verified=42", f.vid)) != 1 {
		t.Fatal("metadata migration changed verification")
	}
	if _, _, n := photoPage(f, "flag=reject&tag=travel"); n != 2 {
		t.Fatal("photo metadata missing after upgrade")
	}
}

func TestPhotoKeywordBounds(t *testing.T) {
	var m mediaMetadata
	data := taggedPhoto()
	for i := 0; i < 500; i++ {
		m.jpegKeywords(data[:i])
	}
	for i := range 150 {
		m.keyword(fmt.Sprint(i))
	}
	if len(m.Keywords) != 64 {
		t.Fatalf("imported %d keywords", len(m.Keywords))
	}
}
