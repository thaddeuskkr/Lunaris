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
	if before.FolderSize != nil {
		t.Fatal("listing measured an uninspected folder")
	}
	f.call("GET", sizeURL+"&details", nil, 200)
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
