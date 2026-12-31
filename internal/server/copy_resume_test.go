package server

import (
	"bytes"
	"crypto/sha256"
	"io"
	"os"
	"testing"
	"time"
)

// Seed precisely the disk and journal state left between two writes. Keep
// the real queue, quota accounting and startup maintenance in the test.
func (f *fixture) interruptedCopy(name string, size, count int64) (string, *resumableCopy) {
	f.Helper()
	u := f.s.current(f.request("GET", "me", nil))
	v := f.s.volumes(user{Admin: true})[0]
	op := f.op("copy", name)
	op.To = "dest"
	id := f.post("jobs", taskRequest{Operation: f.reviewed(op)})
	run(f.s.db, "UPDATE background_jobs SET state='running' WHERE id=?", id)
	stage := f.s.reserveTree(token(), u, v, "dest/"+name, size, count)
	original, err := os.Stat(f.file(name))
	check(err)
	if original.IsDir() {
		check(os.Mkdir(f.file(stage.part()), 0750))
	} else {
		check(os.WriteFile(f.file(stage.part()), nil, 0600))
	}
	part, err := os.Stat(f.file(stage.part()))
	check(err)
	c := &resumableCopy{job: &work{id: id, uid: u.ID, s: f.s}, id: stage.ID}
	c.register(original, part)
	return f.file(stage.part()), c
}

func TestByteResumeRepair(t *testing.T) {
	f := setup(t)
	f.s.tasks.shutdown()
	check(os.Mkdir(f.file("dest"), 0700))
	const size = copyPage + copyBlock + 65537
	const copied = copyPage + 12345
	name := "sample"
	source, err := os.Create(f.file(name))
	check(err)
	block := make([]byte, copyBlock)
	for pos := 0; pos < size; pos += copyBlock {
		block[0] = byte(pos/copyBlock + 1)
		_, err = source.Write(block[:min(copyBlock, size-pos)])
		check(err)
	}
	check(source.Sync())
	check(source.Close())
	stage, c := f.interruptedCopy(name, size, 1)
	src, err := os.Open(f.file(name))
	check(err)
	defer src.Close()
	info, err := src.Stat()
	check(err)
	out, err := os.OpenFile(stage, os.O_RDWR, 0)
	check(err)
	part, err := out.Stat()
	check(err)
	c.transfer(t.Context(), src, out, "", info, part)
	if !f.s.exists("SELECT 1 FROM copy_hashes WHERE page=0 AND length(hashes)=?", 8*sha256.Size) {
		t.Fatal("missing synced checkpoint")
	}
	// An earlier block has silent corruption. The last 12345 bytes made it
	// to disk before SQLite recorded the next page.
	run(f.s.db, "DELETE FROM copy_hashes WHERE page=1")
	check(out.Truncate(copied))
	_, err = out.WriteAt([]byte("broken"), copyBlock+137)
	check(err)
	check(out.Close())
	f.restart()
	id := c.job.id
	f.taskState(id, "done")
	result := f.taskInfo(id)
	if result.Reused != copied-copyBlock || result.Bytes != size {
		t.Fatalf("wrong verified extent: %+v", result)
	}
	dst, err := os.Open(f.file("dest/" + name))
	check(err)
	defer dst.Close()
	final, err := dst.Stat()
	check(err)
	if !os.SameFile(part, final) {
		t.Fatal("discarded the partial file")
	}
	hash := func(file *os.File) []byte {
		h := sha256.New()
		_, err := io.Copy(h, file)
		check(err)
		return h.Sum(nil)
	}
	if !bytes.Equal(hash(src), hash(dst)) {
		t.Fatal("incorrect resumed content")
	}
	if f.s.exists("SELECT 1 FROM copy_hashes UNION ALL SELECT 1 FROM job_copies UNION ALL SELECT 1 FROM tree_reservations") {
		t.Fatal("checkpoint leaked")
	}
}

func TestByteResumeSafety(t *testing.T) {
	f := setup(t)
	f.s.tasks.shutdown()
	check(os.Mkdir(f.file("dest"), 0700))
	jobs := map[string]string{}
	stages := map[string]string{}
	for _, name := range []string{"linked", "substitute", "changed", "cancelled", "conflict", "missing"} {
		check(os.WriteFile(f.file(name), []byte("data"), 0600))
		check(os.Truncate(f.file(name), copyBlock))
		stage, c := f.interruptedCopy(name, copyBlock, 1)
		check(os.WriteFile(stage, []byte("data"), 0600))
		jobs[name] = c.job.id
		stages[name] = stage
	}
	check(os.Link(stages["linked"], f.file("outside")))
	check(os.Rename(stages["substitute"], f.file("aside")))
	check(os.WriteFile(stages["substitute"], []byte("external"), 0600))
	// Hold inode, length and mtime constant. ctime must invalidate reuse.
	src := f.file("changed")
	info, err := os.Stat(src)
	check(err)
	time.Sleep(10 * time.Millisecond)
	file, err := os.OpenFile(src, os.O_WRONLY, 0)
	check(err)
	_, err = file.WriteAt([]byte("edit"), 0)
	check(err)
	check(file.Close())
	check(os.Chtimes(src, info.ModTime(), info.ModTime()))
	run(f.s.db, "UPDATE job_recovery SET cancelled=1 WHERE job=?", jobs["cancelled"])
	check(os.WriteFile(f.file("dest/conflict"), []byte("keep"), 0600))
	check(os.Remove(stages["missing"]))
	f.restart()
	for name, id := range jobs {
		want := "failed"
		if name == "missing" {
			want = "done"
		}
		if name == "cancelled" {
			want = "cancelled"
		}
		f.taskState(id, want)
		if name != "missing" && name != "conflict" {
			if _, err := os.Stat(f.file("dest/" + name)); !os.IsNotExist(err) {
				t.Fatal("unsafe publication", name, err)
			}
		}
	}
	f.s.sweep()
	for p, want := range map[string]string{f.file("outside"): "data", stages["substitute"]: "external", f.file("dest/conflict"): "keep"} {
		got, err := os.ReadFile(p)
		if err != nil || string(got) != want {
			t.Fatal(p, err, "unrelated file changed")
		}
	}
	if _, err := os.Stat(stages["cancelled"]); !os.IsNotExist(err) {
		t.Fatal("cancelled stage survived", err)
	}
	if f.s.exists("SELECT 1 FROM tree_reservations") {
		t.Fatal("failed job retained quota")
	}
}

func TestByteResumeFolder(t *testing.T) {
	f := setup(t)
	f.s.tasks.shutdown()
	check(os.Mkdir(f.file("dest"), 0700))
	const prefix = copyBlock + 31
	const length = copyBlock*2 + 1
	const small = "done"
	check(os.MkdirAll(f.file("tree/nested"), 0700))
	check(os.WriteFile(f.file("tree/nested/big"), []byte("start"), 0600))
	check(os.Truncate(f.file("tree/nested/big"), length))
	check(os.WriteFile(f.file("tree/note"), []byte(small), 0600))
	stage, c := f.interruptedCopy("tree", length+int64(len(small)), 2)
	check(os.Mkdir(stage+"/nested", 0700))
	check(os.WriteFile(stage+"/note", []byte(small), 0600))
	check(os.WriteFile(stage+"/nested/big", []byte("start"), 0600))
	check(os.Truncate(stage+"/nested/big", prefix))
	f.restart()
	f.taskState(c.job.id, "done")
	res := f.taskInfo(c.job.id)
	if res.Reused != prefix+int64(len(small)) {
		t.Fatalf("%+v", res)
	}
	if info, err := os.Stat(f.file("dest/tree/nested/big")); err != nil || info.Size() != length {
		t.Fatal(err)
	}
}

func TestByteResumeShutdown(t *testing.T) {
	if testing.Short() {
		t.Skip("stages a large file")
	}
	f := setup(t)
	check(os.Mkdir(f.file("dest"), 0700))
	check(os.WriteFile(f.file("large"), []byte("start"), 0600))
	check(os.Truncate(f.file("large"), 2*copyPage))
	op := f.op("copy", "large")
	op.To = "dest"
	id := f.post("jobs", taskRequest{Operation: f.reviewed(op)})
	waitFor := func(table string) {
		t.Helper()
		deadline := time.Now().Add(15 * time.Second)
		for !f.s.exists("SELECT 1 FROM " + table) {
			if time.Now().After(deadline) {
				t.Fatal("no stage", table)
			}
			time.Sleep(time.Millisecond)
		}
	}
	waitFor("tree_reservations")
	// The worker can still sync blocks, but cannot publish until the
	// mutation lock is released. This also covers a fully staged file.
	func() {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		waitFor("copy_hashes")
		f.s.tasks.shutdown()
	}()
	f.restart()
	f.taskState(id, "done")
	j := f.taskInfo(id)
	if j.Reused < copyPage || j.Bytes != 2*copyPage {
		t.Fatalf("lost synced bytes during shutdown: %+v", j)
	}
}

// Exercise actual 64-bit offsets without writing 190 GiB of fixture data.
func TestByteResumeHighOffset(t *testing.T) {
	const pos int64 = 190 << 30
	src, err := os.CreateTemp(t.TempDir(), "source")
	check(err)
	defer src.Close()
	out, err := os.CreateTemp(t.TempDir(), "part")
	check(err)
	defer out.Close()
	data := []byte("known partial and remaining bytes")
	_, err = src.WriteAt(data, pos)
	check(err)
	_, err = out.WriteAt(data[:13], pos)
	check(err)
	buf := make([]byte, len(data))
	digest, n := copyRange(t.Context(), src, out, buf, pos, 13, nil)
	if n != 13 || digest != sha256.Sum256(data) {
		t.Fatal("wrong tail")
	}
	// The checkpoint is enough to check intact data on the destination.
	// Don't read an already confirmed source range across the network.
	check(src.Close())
	sum, reused := copyRange(t.Context(), src, out, buf, pos, int64(len(data)), digest[:])
	if sum != digest || reused != int64(len(data)) || !bytes.Equal(buf, data) {
		t.Fatal("wrong offset or bytes")
	}
}
