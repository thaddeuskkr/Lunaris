package server

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func probe(t *testing.T, s *Server, route string, want int) {
	t.Helper()
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest("GET", route, nil))
	if w.Code != want || w.Body.Len() != 0 {
		t.Fatalf("GET %s returned %d, %q", route, w.Code, w.Body.String())
	}
}

func TestInstanceLockAndReadiness(t *testing.T) {
	f := setup(t)
	for range 2 {
		other, err := New(fstest.MapFS{})
		if err == nil {
			other.Close()
			t.Fatal("second server acquired the same directory")
		}
		if !strings.Contains(err.Error(), "Another Lunaris instance") {
			t.Fatal(err)
		}
	}
	if err := PrepareBackup(); err == nil {
		t.Fatal("offline backup during use")
	}
	probe(t, f.s, "/healthz", 200)
	probe(t, f.s, "/readyz", 200)
	f.restart()
	probe(t, f.s, "/readyz", 200)
	check(f.s.db.Close())
	probe(t, f.s, "/readyz", 503)
	probe(t, f.s, "/healthz", 200)
}

func TestStorageMarkerAndReconnect(t *testing.T) {
	f := setup(t)
	location := canonical(f.dir)
	old := f.dir + "-mounted"
	check(os.Rename(f.dir, old))
	check(os.Mkdir(f.dir, 0700))
	probe(t, f.s, "/readyz", 503)
	f.call("POST", "uploads", f.upload("wrong", []byte("a")), 409)
	f.restart()
	probe(t, f.s, "/readyz", 503)
	probe(t, f.s, "/healthz", 200)
	f.call("POST", "uploads", f.upload("wrong", []byte("a")), 403)
	in := object{"name": "My files", "id": f.vid, "root": location}
	reconnect := func(want int) {
		t.Helper()
		w := f.postWhenStorageIdle("admin/volume", in)
		if w.Code != want || (want == 409 && !strings.Contains(w.Body.String(), "Storage marker missing or changed")) {
			t.Fatalf("reconnect: expected %d, got %d: %s", want, w.Code, w.Body.String())
		}
	}
	reconnect(409)
	children, err := os.ReadDir(f.dir)
	check(err)
	if len(children) != 0 {
		t.Fatal("replacement mount received data")
	}
	check(os.WriteFile(f.file(volumeMarker), []byte(token()), 0600))
	reconnect(409)
	check(os.Rename(f.dir, f.dir+"-wrong"))
	check(os.Rename(old, f.dir))
	reconnect(200)
	probe(t, f.s, "/readyz", 200)
	f.call("POST", "uploads", f.upload("right", []byte("a")), 200)
}

func TestCopyStageRestart(t *testing.T) {
	f := setup(t)
	home := f.home()
	dbPath := filepath.Join(f.s.Config.Data, "lunaris.db")
	f.s.Close()
	f.s = nil

	// Construct the crash image offline. A running maintenance sweep can
	// otherwise remove the half-built fixture before the restart.
	db, err := sql.Open("sqlite", dbPath)
	check(err)
	defer db.Close()
	var orphans, unrelated []string
	for _, vid := range []string{f.vid, home} {
		root := f.dir
		if vid == home {
			root = filepath.Join(root, personalDir, vid)
		}
		id := token()
		run(db, "INSERT INTO copy_stages(id,vid) VALUES(?,?)", id, vid)
		orphan := filepath.Join(root, copyStage(id))
		check(os.Mkdir(orphan, 0700))
		check(os.WriteFile(filepath.Join(orphan, "partial"), []byte("partial"), 0600))
		orphanLike := filepath.Join(root, copyStage(token()))
		check(os.WriteFile(orphanLike, []byte("unrelated"), 0600))
		orphans = append(orphans, orphan)
		unrelated = append(unrelated, orphanLike)
	}
	check(db.Close())
	f.restart()
	for _, orphan := range orphans {
		if _, err := os.Stat(orphan); !os.IsNotExist(err) {
			t.Fatal("staging left behind", err)
		}
	}
	for _, name := range unrelated {
		if _, err := os.Stat(name); err != nil {
			t.Fatal("unowned files removed", err)
		}
	}
	if len(f.s.rows("SELECT 1 FROM copy_stages")) != 0 {
		t.Fatal("stale copy journal")
	}
}

func TestPreparedBackupRebindsVerifiedFiles(t *testing.T) {
	f := setup(t)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
	check(os.Mkdir(f.file("album"), 0700))
	for _, name := range []string{"album/a", "album/b", "removed"} {
		check(os.WriteFile(f.file(name), []byte(name), 0600))
	}
	var page struct {
		Items    []item
		FolderID string
	}
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=album", nil, 200).Body.Bytes(), &page))
	_, single := f.shareLink(page.Items[0].ID, "")
	_, folder := f.shareLink(page.FolderID, "")
	_, selection := f.selectionLink([]string{page.Items[0].ID, page.Items[1].ID}, "")
	f.call("POST", "files", f.op("delete", "removed"), 200)
	trash := f.s.rows("SELECT id FROM retained")[0]["id"].(string)
	f.s.Close()
	f.s = nil
	check(PrepareBackup())
	old := f.dir + "-old"
	check(os.Rename(f.dir, old))
	check(os.CopyFS(f.dir, os.DirFS(old)))
	check(os.WriteFile(f.file("album/a"), []byte("changed"), 0600))
	if opened, err := New(fstest.MapFS{}); err == nil {
		opened.Close()
		t.Fatal("mismatched restore accepted")
	}
	check(os.WriteFile(f.file("album/a"), []byte("album/a"), 0600))
	f.restart()
	for _, link := range []string{single, folder, selection} {
		f.call("GET", link+"/download", nil, 200)
	}
	f.call("POST", "history/"+trash, object{"op": "restore"}, 200)
	data, err := os.ReadFile(f.file("removed"))
	check(err)
	if string(data) != "removed" || len(f.s.rows("SELECT 1 FROM backup_manifest")) != 0 {
		t.Fatal("incomplete restore")
	}
	// Restore authority must not survive a successful boot.
	check(os.Rename(f.file("album/a"), f.file("original")))
	check(os.WriteFile(f.file("album/a"), []byte("album/a"), 0600))
	f.restart()
	f.call("GET", single+"/download", nil, 404)
}

func TestQuotaReconciliation(t *testing.T) {
	f := setup(t)
	run(f.s.db, "UPDATE volumes SET quota=5 WHERE id=?", f.vid)
	data := []byte("test")
	id := f.post("uploads", f.upload("a", data))
	f.call("PUT", "uploads/"+id+"/0", data, 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	f.call("POST", "uploads", f.upload("over", []byte("zz")), 413)
	f.call("POST", "files", f.op("delete", "a"), 200)
	id = f.post("uploads", f.upload("pending", data))
	check(os.WriteFile(f.file("external"), []byte("outside"), 0600))
	f.s.mu.Lock()
	snap := f.s.driveTotals[f.vid]
	snap.until = time.Time{}
	f.s.driveTotals[f.vid] = snap
	f.s.mu.Unlock()
	f.call("POST", "uploads?resume="+id, f.upload("pending", data), 413)
	f.call("DELETE", "uploads/"+id, nil, 200)
	t.Setenv("LUNARIS_QUOTA_RECHECK", "0")
	f.restart()
	f.call("POST", "uploads", f.upload("over", data), 413)
	check(os.Remove(f.file("external")))
	f.call("POST", "uploads", f.upload("fit", data), 200)
}

func TestLegacyDriveEnrollment(t *testing.T) {
	f := setup(t)
	empty := canonical(t.TempDir())
	in := object{"name": "Offline", "root": empty}
	in["id"] = f.post("admin/volume", in)
	// Simulate the first boot of an unmarked installation. An existing
	// private base has evidence of use, an empty secondary mount does not.
	run(f.s.db, "DELETE FROM storage_markers")
	check(os.Remove(f.file(volumeMarker)))
	check(os.Remove(filepath.Join(empty, volumeMarker)))
	f.restart()
	probe(t, f.s, "/readyz", 503)
	f.call("GET", "files?volume="+f.vid, nil, 200)
	if entries, err := os.ReadDir(empty); err != nil || len(entries) != 0 {
		t.Fatal("enrolled an empty directory on upgrade", err)
	}
	f.call("POST", "admin/volume", in, 200)
	probe(t, f.s, "/readyz", 200)
	f.restart()
	probe(t, f.s, "/readyz", 200)
}

func TestPortableIdentitiesOnShutdown(t *testing.T) {
	t.Setenv("LUNARIS_PORTABLE_IDENTITIES", "1")
	f := setup(t)
	check(os.WriteFile(f.file("photo"), []byte("original"), 0600))
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &page))
	_, link := f.shareLink(page.Items[0].ID, "")
	f.s.Close()
	f.s = nil
	old := f.dir + "-before"
	check(os.Rename(f.dir, old))
	check(os.CopyFS(f.dir, os.DirFS(old)))
	f.restart()
	if got := f.call("GET", link+"/download", nil, 200).Body.String(); got != "original" {
		t.Fatal("incorrect contents after migration")
	}
}
