package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestOverviewAndRecovery(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	check(os.Mkdir(f.file("albums"), 0700))
	for _, name := range []string{"albums/a.txt", "albums/b.txt"} {
		check(os.WriteFile(f.file(name), []byte("sample"), 0600))
	}
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND content<>'' GROUP BY content HAVING count(*)=2", f.vid)
	for range 2 {
		f.call("POST", "index", object{"volume": f.vid, "check": true}, 200)
		waitForIndex(f, "SELECT 1 FROM index_status WHERE vid=? AND requested=0", f.vid)
	}
	summary := f.call("GET", "admin/overview", nil, 200).Body.String()
	if strings.Contains(summary, f.dir) || !strings.Contains(summary, "connections") {
		t.Fatal(summary)
	}
	var report struct {
		Totals, Duplicates struct{ Bytes int }
		Folders            []struct{ Name string }
	}
	check(json.Unmarshal(f.call("GET", "admin/storage?volume="+f.vid, nil, 200).Body.Bytes(), &report))
	if report.Totals.Bytes != 12 || report.Duplicates.Bytes != 6 || len(report.Folders) != 1 || report.Folders[0].Name != "albums" {
		t.Fatal(report)
	}
	sizeURL := "size?volume=" + f.vid + "&path=albums"
	listed := func() item {
		t.Helper()
		var page struct{ Items []item }
		check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&hidden=0", nil, 200).Body.Bytes(), &page))
		if len(page.Items) != 1 || page.Items[0].Name != "albums" {
			t.Fatal(page)
		}
		return page.Items[0]
	}
	before := listed()
	if before.FolderSize == nil || *before.FolderSize != 12 {
		t.Fatal("index did not populate size before opening Details")
	}
	var initial sizeSummary
	check(json.Unmarshal(f.call("GET", sizeURL+"&details", nil, 200).Body.Bytes(), &initial))
	if initial.Bytes != 12 || initial.Files != 2 || initial.Folders != 0 || f.s.exists("SELECT 1 FROM folder_sizes") {
		t.Fatal("Details did not reuse the indexed total", initial)
	}
	check(os.WriteFile(f.file("albums/a.txt"), []byte("sample1"), 0600))
	if got := listed(); got.Size != before.Size || got.FolderSize == nil || *got.FolderSize != 12 {
		t.Fatal("listing must reuse the cached total without changing filesystem metadata", got)
	}
	if f.call("GET", sizeURL+"&refresh", nil, 200).Body.String() != "13\n" {
		t.Fatal("bad size")
	}
	if got := listed().FolderSize; got == nil || *got != 13 {
		t.Fatal("listing did not pick up recalculated size")
	}
	f.call("POST", "files", f.op("delete", "albums/a.txt", "albums/b.txt"), 200)
	if listed().FolderSize != nil {
		t.Fatal("stale size after deleting files")
	}
	rows := f.s.rows("SELECT id FROM retained")
	ids := []string{rows[0]["id"].(string), "expired", rows[1]["id"].(string)}
	var out []struct{ Path, Error string }
	check(json.Unmarshal(f.call("POST", "history/restore", object{"ids": ids}, 200).Body.Bytes(), &out))
	if len(out) != 3 || out[0].Path == "" || out[2].Path == "" || out[1].Error == "" {
		t.Fatal(out)
	}
	f.post("admin/user", object{"name": "guest", "password": "a long test secret"})
	f.cookie = f.call("POST", "login", object{"name": "guest", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	for _, endpoint := range []string{"admin/storage?volume=" + f.vid, "admin/overview", "admin/thumbnail-cache"} {
		f.call("GET", endpoint, nil, 403)
	}
}

func TestFolderSizeCache(t *testing.T) {
	f := setup(t)
	for _, name := range []string{"work/deep", "workshop"} {
		check(os.MkdirAll(f.file(name), 0700))
	}
	check(os.WriteFile(f.file("work/deep/doc"), []byte("hello"), 0600))
	measure := func(p string) sizeSummary {
		t.Helper()
		var result sizeSummary
		check(json.Unmarshal(f.call("GET", "size?volume="+f.vid+"&details&path="+p, nil, 200).Body.Bytes(), &result))
		return result
	}
	reindex := func() { f.s.indexPass(t.Context(), map[string]bool{f.vid: true}) }
	reindex()
	// Simulate old measurements without delaying the test. Neither a restart
	// nor rebuilding the index for unchanged contents should expire them.
	run(f.s.db, "UPDATE indexed_sizes SET measured=1")
	f.restart()
	reindex()
	if m := measure("work"); m.Measured != 1 || m.Bytes != 5 || m.Files != 1 || m.Folders != 1 {
		t.Fatal("unchanged measurement expired", m)
	}
	var page struct {
		Revision string
		Items    []item
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&watch=1", nil, 200).Body.Bytes(), &page))
	visible := []object{}
	for _, it := range page.Items {
		if it.FolderSize == nil || *it.FolderSize != map[string]int64{"work": 5, "workshop": 0}[it.Name] {
			t.Fatal("missing persisted size", it)
		}
		visible = append(visible, object{"Path": it.Path, "Dir": true, "Modified": it.Modified, "Size": it.Size, "FolderSize": it.FolderSize})
	}
	watch := func() bool {
		var out struct{ Changed bool }
		check(json.Unmarshal(f.call("POST", "files/changes", object{"volume": f.vid, "revision": page.Revision, "visible": visible}, 200).Body.Bytes(), &out))
		return out.Changed
	}
	if watch() {
		t.Fatal("unchanged folder reported a change")
	}
	f.call("POST", "files", f.op("create", "work/deep/new"), 200)
	if !watch() || f.s.exists("SELECT 1 FROM indexed_sizes WHERE path<>'workshop'") || measure("workshop").Measured != 1 {
		t.Fatal("a nested write must invalidate exactly the affected branch")
	}
	reindex()
	if m := measure("work"); m.Bytes != 5 || m.Files != 2 || m.Folders != 1 {
		t.Fatal("index did not repopulate invalidated total", m)
	}
	check(os.WriteFile(f.file("work/deep/doc"), []byte("external"), 0600))
	reindex()
	if !watch() || measure("work").Bytes != 8 || measure("work/deep").Bytes != 8 || measure("").Bytes != 8 || measure("workshop").Measured != 1 || f.s.exists("SELECT 1 FROM folder_sizes") {
		t.Fatal("inventory missed a nested edit or dropped an unrelated measurement")
	}
}
