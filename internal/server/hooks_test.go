package server

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestFileEvents(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "Record hook")
	output := filepath.Join(dir, "events")
	check(os.WriteFile(file, []byte("#!/bin/sh\n[ \"$#\" = 0 ] && [ -z \"$LUNARIS_DATA_DIR$TEST_HOOK_SECRET\" ] || exit 1\ncat >> '"+strings.ReplaceAll(output, "'", "'\\''")+"'\n"), 0700))
	t.Setenv("TEST_HOOK_SECRET", "sensitive")
	t.Setenv("LUNARIS_EVENT_HOOK", file)
	f := setup(t)
	uid := f.s.current(f.request("GET", "me", nil)).ID
	f.call("POST", "admin/volume", object{"name": "Forbidden", "root": dir}, 400)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 1}, 200)
	f.call("POST", "files", operation{Volume: f.home(), Op: "create", Paths: []string{"private.txt"}}, 200)
	f.call("POST", "files", f.op("mkdir", "files"), 200)
	name := "single ' quote $HOME.txt"
	f.call("POST", "files", f.op("create", name), 200)
	f.call("POST", "files", f.op("create", name), 409)
	f.call("POST", "files", operation{Volume: f.vid, Op: "rename", Paths: []string{name}, Name: "one.txt"}, 200)
	f.call("POST", "files", operation{Volume: f.vid, Op: "copy", Paths: []string{"one.txt"}, To: "files"}, 200)
	f.call("POST", "files", f.op("delete", "files/one.txt"), 200)
	var id string
	check(f.s.db.QueryRow("SELECT id FROM retained WHERE path='files/one.txt' AND state='stored'").Scan(&id))
	f.call("POST", "history/"+id, object{"op": "restore"}, 200)
	f.call("POST", "files", f.op("delete", "files/one.txt"), 200)
	f.call("POST", "files", operation{Volume: f.vid, Op: "move", Paths: []string{"one.txt"}, To: "files"}, 200)
	uploaded := f.post("uploads", f.upload("owned.txt", []byte("abc")))
	f.call("PUT", "uploads/"+uploaded+"/0", []byte("abc"), 200)
	f.call("POST", "uploads/"+uploaded+"/finish", nil, 200)
	var page struct{ FolderID string }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=files", nil, 200).Body.Bytes(), &page))
	share, public := f.shareLink(page.FolderID, "")
	f.call("PUT", "shares/"+share, object{"permissions": guestWrite | guestDelete}, 200)
	f.cookie = ""
	f.call("PUT", public+"/file?name=new.txt", []byte("new"), 200)
	f.call("DELETE", public+"/file?path=new.txt", nil, 200)
	want := []fileEvent{
		{0, f.vid, uid, "mkdir", "files", ""},
		{0, f.vid, uid, "create", name, ""},
		{0, f.vid, uid, "rename", name, "one.txt"},
		{0, f.vid, uid, "copy", "one.txt", "files/one.txt"},
		{0, f.vid, uid, "delete", "files/one.txt", ""},
		{0, f.vid, uid, "restore", "files/one.txt", "files/one.txt"},
		{0, f.vid, uid, "delete", "files/one.txt", ""},
		{0, f.vid, uid, "move", "one.txt", "files/one.txt"},
		{0, f.vid, uid, "upload", "owned.txt", ""},
		{0, f.vid, "", "upload", "files/new.txt", ""},
		{0, f.vid, "", "delete", "files/new.txt", ""},
	}
	end := time.Now().Add(5 * time.Second)
	for {
		data, _ := os.ReadFile(output)
		if strings.Count(string(data), "\n") < len(want) && time.Now().Before(end) {
			time.Sleep(20 * time.Millisecond)
			continue
		}
		lines := strings.Split(strings.TrimSpace(string(data)), "\n")
		if len(lines) != len(want) {
			t.Fatalf("unexpected event count %+v", lines)
		}
		for i, line := range lines {
			var got fileEvent
			check(json.Unmarshal([]byte(line), &got))
			if got.Time <= 0 {
				t.Fatal("missing event time")
			}
			got.Time = 0
			if got != want[i] {
				t.Fatalf("event %d: got %+v, want %+v", i, got, want[i])
			}
		}
		break
	}
}

func TestFileHookGuardrails(t *testing.T) {
	t.Setenv("LUNARIS_DATA_DIR", t.TempDir())
	t.Setenv("LUNARIS_STORAGE_BASE", "")
	t.Setenv("LUNARIS_EVENT_HOOK", "relative")
	if s, e := New(fstest.MapFS{}); e == nil {
		s.Close()
		t.Fatal("accepted relative hook")
	}
	file := filepath.Join(t.TempDir(), "slow")
	check(os.WriteFile(file, []byte("#!/bin/sh\nsleep 30\n"), 0700))
	info, e := os.Stat(file)
	check(e)
	h := &eventHook{executable: file, info: info, queue: make(chan fileEvent, 1)}
	server := &Server{events: h}
	server.emitEvent(volume{ID: "private", Personal: true}, "", "upload", "secret", "")
	server.emitEvent(volume{ID: "shared"}, "", "upload", "sub/.lunaris-stage", "")
	if len(h.queue) != 0 {
		t.Fatal("unexpected event")
	}
	v := volume{ID: "shared"}
	server.emitEvent(v, "actor", "create", "doc", "")
	server.emitEvent(v, "actor", "create", "next", "")
	if h.dropped.Load() != 1 {
		t.Fatal("overflow not bounded")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	start := time.Now()
	if h.invoke(ctx, <-h.queue) == nil || time.Since(start) > 3*time.Second {
		t.Fatal("hook not cancelled")
	}
	check(os.WriteFile(file, []byte("#!/bin/sh\nexit 0\n"), 0700))
	if h.invoke(context.Background(), fileEvent{}) == nil {
		t.Fatal("accepted modified hook")
	}
}
