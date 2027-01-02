package server

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// Exercise WebDAVFS itself, including its OPTIONS capability probe, file
// open/close locks, conditional PUT and save-by-rename behavior.
func TestWebDAVMacOS(t *testing.T) {
	if !flagEnabled(os.Getenv("LUNARIS_TEST_WEBDAV")) {
		t.Skip("Set LUNARIS_TEST_WEBDAV=1 to run the macOS WebDAV mount integration")
	}
	t.Setenv("LUNARIS_WEBDAV", "true")
	f := setup(t)
	d, other := f.mountPassword(false), f.mountPassword(false)
	// Keep the mount and listener up while restarting the application.
	var serving sync.RWMutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serving.RLock()
		defer serving.RUnlock()
		f.s.ServeHTTP(w, r)
	}))
	defer srv.Close()
	// Never recursively remove a mount point, even if unmount fails.
	dir := checked(os.MkdirTemp("", "lunaris-mount-"))
	defer os.Remove(dir)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/expect", "-c", `
        log_user 0
        set timeout 8
        spawn /sbin/mount_webdav -S -i -o nobrowse $env(URL) $env(DIR)
        expect {
            -nocase -re "username:|user name:|name:" { send -- "lunaris\r"; exp_continue }
            -nocase -re "password:" { send -- "$env(SECRET)\r"; exp_continue }
            timeout { exit 124 }
            eof { exit [lindex [wait] 3] }
        }
    `)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "SECRET=" + d.Password, "DIR=" + dir, "URL=" + srv.URL + "/"}
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if out, err := exec.Command("/sbin/umount", dir).CombinedOutput(); err != nil {
			t.Errorf("unmount: %s %v", out, err)
		}
	}()

	entries := checked(os.ReadDir(dir))
	if len(entries) != 1 || entries[0].Name() != "Shared storage" || !entries[0].IsDir() {
		t.Fatalf("unexpected WebDAV root: %v", entries)
	}
	drive := filepath.Join(dir, entries[0].Name())
	// Finder can delete invalid metadata while the mount is live. This
	// fixture is an actual Finder layout from an isolated test folder.
	layout := checked(os.ReadFile("testdata/finder.view"))
	// Finder writes the drive's own view one level above the drive.
	for _, parent := range []string{dir, drive} {
		metadata := filepath.Join(parent, ".DS_Store")
		check(os.WriteFile(metadata, layout, 0600))
		if !bytes.Equal(checked(os.ReadFile(metadata)), layout) {
			t.Fatal("WebDAVFS metadata differs from the saved layout")
		}
	}
	if _, err := os.Stat(f.file(".DS_Store")); !os.IsNotExist(err) {
		t.Fatal("WebDAVFS persisted .DS_Store on the drive")
	}
	const name = "test & file.txt"
	file := filepath.Join(drive, name)
	uri := "/" + f.vid + "/test%20%26%20file.txt"
	data := bytes.Repeat([]byte("Finder upload\n"), 100000)
	func() {
		handle, err := os.Create(file)
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if err := handle.Close(); err != nil {
				t.Fatal(err)
			}
		}()
		f.dav(other.Password, "PUT", uri, "competing edit", 423)
		func() {
			serving.Lock()
			defer serving.Unlock()
			f.restart()
		}()
		f.dav(other.Password, "PUT", uri, "after restart", 423)
		// Read through a second device to avoid WebDAVFS's local cache.
		for _, path := range []string{"/.DS_Store", "/" + f.vid + "/.DS_Store"} {
			saved := f.dav(other.Password, "GET", path, "", 200, "User-Agent", "WebDAVFS/4.0")
			if !bytes.Equal(saved.Body.Bytes(), layout) {
				t.Fatal("WebDAVFS layout did not survive restart", path)
			}
		}
		replacement := f.upload(name, []byte("competing upload"))
		replacement.Policy = "replace"
		f.call("POST", "uploads", replacement, 423)
		f.call("POST", "files", f.op("delete", name), 423)
		if _, err := handle.Write(data); err != nil {
			t.Fatal(err)
		}
	}()
	if got := checked(os.ReadFile(f.file(name))); !bytes.Equal(got, data) {
		t.Fatal("mounted upload differs from the stored file")
	}
	f.dav(other.Password, "LOCK", uri, davExclusive, 200)
	// The second device can lock immediately after macOS closes the handle.
	f.call("DELETE", "devices/"+other.ID, nil, 200)
	check(os.WriteFile(file, []byte("updated"), 0600))
	if got := string(checked(os.ReadFile(f.file(name)))); got != "updated" {
		t.Fatal(got)
	}
	tmp := filepath.Join(drive, "temp")
	check(os.WriteFile(tmp, []byte("atomic update"), 0600))
	check(os.Rename(tmp, file))
	if got := string(checked(os.ReadFile(f.file(name)))); got != "atomic update" {
		t.Fatal(got)
	}
	renamed := filepath.Join(drive, "renamed")
	check(os.Rename(file, renamed))
	if got := string(checked(os.ReadFile(renamed))); got != "atomic update" {
		t.Fatal(got)
	}
	check(os.Remove(renamed))
	if _, err := os.Stat(f.file("renamed")); !os.IsNotExist(err) {
		t.Fatalf("delete: %v", err)
	}
}
