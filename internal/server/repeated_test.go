package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

func TestManifestKeys(t *testing.T) {
	for _, hashes := range []string{"", digest("tail"), strings.Repeat(digest("block"), 4096)} {
		size := int64(len(hashes)/64) * mib
		if manifestKey(size, mib, hashes) != digest(fmt.Sprintf("%d:%d:%s", size, mib, hashes)) {
			t.Fatal("upload key differs from persisted format")
		}
		if hashManifest("a:b/写真:", hashes) != digest("a:b/写真:"+hashes) {
			t.Fatal("guest key differs from persisted format")
		}
	}
}

func BenchmarkUploadManifest(b *testing.B) {
	in := manifest{Size: 1 << 36, Chunk: 1 << 24}
	for i := range 4096 {
		in.Hashes = append(in.Hashes, digest(fmt.Sprint(i)))
	}
	b.ReportAllocs()
	for b.Loop() {
		in.validateHashes("Invalid SHA-256 digest")
		manifestKey(in.Size, in.Chunk, strings.Join(in.Hashes, ""))
	}
}

func TestUploadPoliciesAndRepeatedChunks(t *testing.T) {
	f := setup(t)
	for _, value := range []string{strings.Repeat("f", 63), strings.Repeat("a", 65), strings.Repeat("A", 64), strings.Repeat("0", 63) + "g"} {
		invalid := f.upload("invalid.bin", []byte("x"))
		invalid.Hashes[0] = value
		if !strings.Contains(f.call("POST", "uploads", invalid, 400).Body.String(), "Invalid SHA-256 digest") {
			t.Fatal("wrong digest error")
		}
	}
	data := bytes.Repeat([]byte{78}, mib)
	m := f.upload("repeated.bin", data, data, data, []byte("suffix"))
	id := f.post("uploads", m)
	path := "uploads/" + id
	diff := m
	diff.Policy = "replace"
	f.call("POST", "uploads?strict=1", diff, 409)
	f.call("PUT", path+"/0", data, 200)
	if !strings.Contains(f.call("POST", path+"/finish", nil, 200).Body.String(), `"missing":[1,2,3]`) {
		t.Fatal("unconfirmed chunks incorrectly acknowledged")
	}
	f.call("PUT", path+"/3", []byte("suffix"), 200)
	f.call("POST", path+"/finish", nil, 200)
	f.restart()
	got, e := os.ReadFile(f.file(m.Path))
	check(e)
	if !bytes.Equal(got, append(bytes.Repeat(data, 3), []byte("suffix")...)) {
		t.Fatal("incorrect repeated chunk")
	}
	for _, policy := range []string{"different", "skip", "newer"} {
		m.Policy = policy
		m.Mtime += 1000
		var result struct {
			ID, State          string
			Skipped, Identical bool
		}
		check(json.Unmarshal(f.call("POST", "uploads", m, 200).Body.Bytes(), &result))
		if result.ID != "" || !result.Skipped || !result.Identical || result.State != "done" {
			t.Fatal("duplicate", policy, result)
		}
	}
	if _, e = os.Stat(f.file("repeated (1).bin")); !os.IsNotExist(e) {
		t.Fatal("duplicate created")
	}
	// An old source must not overwrite a newer destination. Recheck on finish too.
	newer := f.upload(m.Path, []byte("older"))
	newer.Policy = "newer"
	newer.Mtime--
	if !strings.Contains(f.call("POST", "uploads", newer, 200).Body.String(), `"skipped":true`) {
		t.Fatal("newer file overwritten")
	}
	newer.Mtime += 2000
	uploading := f.post("uploads", newer)
	f.call("PUT", "uploads/"+uploading+"/0", []byte("older"), 200)
	check(os.Chtimes(f.file(m.Path), time.Now(), time.Now()))
	f.call("POST", "uploads/"+uploading+"/finish", nil, 409)
	f.call("DELETE", "uploads/"+uploading+"?cancel", nil, 200)
	newFile := f.upload(m.Path, []byte("fresh"))
	newFile.Policy = "different"
	newID := f.post("uploads", newFile)
	f.call("PUT", "uploads/"+newID+"/0", []byte("fresh"), 200)
	f.call("POST", "uploads/"+newID+"/finish", nil, 200)
	got, e = os.ReadFile(f.file(m.Path))
	check(e)
	if string(got) != "fresh" {
		t.Fatal("different file not replaced")
	}
}

func TestExternalIndexReuse(t *testing.T) {
	f := setup(t)
	check(os.WriteFile(f.file("external.txt"), []byte("existing"), 0600))
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='external.txt' AND content<>''", f.vid)
	m := f.upload("copy.txt", []byte("existing"))
	m.Chunk = 2 * mib
	id := f.post("uploads", m)
	if !strings.Contains(f.call("GET", "uploads/"+id, nil, 200).Body.String(), `"missing":[]`) {
		t.Fatal("external upload not reused")
	}
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	check(os.WriteFile(f.file("external.txt"), []byte("changed!"), 0600))
	got, e := os.ReadFile(f.file(m.Path))
	check(e)
	if string(got) != "existing" {
		t.Fatal("reuse did not isolate subsequent edits")
	}
}

func TestLinkedUploadUpgrade(t *testing.T) {
	f := setup(t)
	data := []byte("existing upload")
	m := f.upload("copy.txt", data)
	id := f.post("uploads", m)
	f.call("PUT", "uploads/"+id+"/0", data, 200)

	// Simulate an old installation with two published names and a third
	// fully acknowledged, still-unpublished name for the same file.
	part := f.file(f.s.load(id).part())
	check(os.Link(part, f.file("first.txt")))
	check(os.Link(part, f.file("second.txt")))
	run(f.s.db, "UPDATE settings SET value=json_set(value,'$.Deduplicate',json('true')) WHERE key='runtime'")
	f.restart()
	if strings.Contains(f.call("GET", "admin/settings", nil, 200).Body.String(), `"Deduplicate"`) {
		t.Fatal("obsolete setting exposed")
	}
	if got := f.post("uploads?resume="+id, m); got != id {
		t.Fatal("lost pending upload")
	}
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	if _, e := os.Stat(part); !os.IsNotExist(e) || f.s.exists("SELECT 1 FROM copy_stages") {
		t.Fatal("staging files or journal left behind")
	}
	check(os.WriteFile(f.file("first.txt"), []byte("changed"), 0600))
	for file, want := range map[string]string{"second.txt": "changed", m.Path: string(data)} {
		got, e := os.ReadFile(f.file(file))
		check(e)
		if string(got) != want {
			t.Fatalf("%s: got %q, want %q", file, got, want)
		}
	}
}
