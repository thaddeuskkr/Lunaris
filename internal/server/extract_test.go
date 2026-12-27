package server

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestArchiveSelection(t *testing.T) {
	f := setup(t)
	check(os.MkdirAll(f.file("folder/empty"), 0700))
	check(os.WriteFile(f.file("folder/save.txt"), []byte("contents"), 0600))
	check(os.WriteFile(f.file("folder/skip.txt"), []byte("skip"), 0600))
	for _, format := range []string{"zip", "tar", "tar.gz", "tar.xz"} {
		op := f.op("", "folder")
		op.Format = format
		data := f.call("POST", "archive", op, 200).Body.Bytes()
		p := "bundle." + format
		check(os.WriteFile(f.file(p), data, 0600))
		run(f.s.db, "INSERT INTO files VALUES(?,?,?)", format, f.vid, p)
		base := "files/" + format + "/"
		var res struct {
			Version string
			Entries []member
		}
		check(json.Unmarshal(f.call("GET", base+"entries", nil, 200).Body.Bytes(), &res))
		in := extraction{Name: "output-" + format, Version: res.Version}
		for i, m := range res.Entries {
			if m.Path == "folder/save.txt" || m.Path == "folder/empty" {
				in.Entries = append(in.Entries, i)
			}
		}
		f.call("POST", base+"extract", in, 200)
		b, e := os.ReadFile(f.file(in.Name + "/folder/save.txt"))
		check(e)
		if string(b) != "contents" {
			t.Fatal("wrong data")
		}
		_, e = os.Stat(f.file(in.Name + "/folder/empty"))
		check(e)
		if _, e = os.Stat(f.file(in.Name + "/folder/skip.txt")); !os.IsNotExist(e) {
			t.Error("extracted unselected file")
		}
		f.call("POST", base+"extract", in, 409)
		check(os.WriteFile(f.file(p), data[:10], 0600))
		in.Name += "changed"
		f.call("POST", base+"extract", in, 409)
	}
}
func TestArchiveValidation(t *testing.T) {
	f := setup(t)
	run(f.s.db, "INSERT INTO files VALUES(?,?,?)", "test", f.vid, "test.zip")
	for _, names := range [][]string{{"../oops"}, {"/abs"}, {"bad\\file"}, {"a/.lunaris-part-1"}, {"C:/file"}, {"a", "A/b"}, {"a", "a"}, {"foo/ok", "FOO/bad"}, {"link"}} {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		for _, name := range names {
			h := zip.FileHeader{Name: name}
			if name == "link" {
				h.SetMode(os.ModeSymlink | 0777)
			}
			_, e := z.CreateHeader(&h)
			check(e)
		}
		check(z.Close())
		check(os.WriteFile(f.file("test.zip"), b.Bytes(), 0600))
		f.call("GET", "files/test/entries", nil, 400)
	}
	run(f.s.db, "UPDATE files SET path='test.tar' WHERE id='test'")
	for _, h := range []tar.Header{{Name: "link", Typeflag: tar.TypeLink, Linkname: "foo"}, {Name: "link", Typeflag: tar.TypeSymlink, Linkname: "foo"}, {Name: strings.Repeat("a/", 50) + "b"}, {Name: "large", Size: 1 << 32}} {
		var b bytes.Buffer
		tw := tar.NewWriter(&b)
		check(tw.WriteHeader(&h))
		check(os.WriteFile(f.file("test.tar"), b.Bytes(), 0600))
		code := 400
		if h.Typeflag == 0 {
			code = 413
		}
		f.call("GET", "files/test/entries", nil, code)
	}
}

func TestExtractionGuards(t *testing.T) {
	f := setup(t)
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	out, e := z.CreateHeader(&zip.FileHeader{Name: "data/file.txt", Method: zip.Store})
	check(e)
	_, e = out.Write([]byte("example payload"))
	check(e)
	check(z.Close())
	check(os.Mkdir(f.file("Review"), 0700))
	p := "Review/archive.zip"
	check(os.WriteFile(f.file(p), b.Bytes(), 0600))
	run(f.s.db, "INSERT INTO files VALUES('archive',?,?),('review',?,'Review')", f.vid, p, f.vid)
	_, _ = f.shareLink("review", "")
	var in extraction
	inspect := func() {
		var meta struct {
			Version string
			Shared  bool
		}
		check(json.Unmarshal(f.call("GET", "files/archive/entries", nil, 200).Body.Bytes(), &meta))
		in.Version, in.Shared = meta.Version, meta.Shared
		in.Name = "output"
		in.Entries = []int{0}
	}
	inspect()
	if !in.Shared {
		t.Error("expected sharing warning")
	}
	in.Shared = false
	f.call("POST", "files/archive/extract", in, 409)
	in.Shared = true
	run(f.s.db, "UPDATE volumes SET quota=? WHERE id=?", b.Len()+1, f.vid)
	f.call("POST", "files/archive/extract", in, 413)
	run(f.s.db, "UPDATE volumes SET quota=0 WHERE id=?", f.vid)
	damaged := bytes.Replace(b.Bytes(), []byte("example payload"), []byte("damaged payload"), 1)
	check(os.WriteFile(f.file(p), damaged, 0600))
	inspect()
	f.call("POST", "files/archive/extract", in, 400)
	if _, e = os.Stat(f.file("Review/output")); !os.IsNotExist(e) {
		t.Fatal("partial publication")
	}
	entries, e := os.ReadDir(f.dir)
	check(e)
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), stage+"-part-") {
			t.Error("staging survived failed extraction")
		}
	}
	if len(f.s.rows("SELECT 1 FROM uploads WHERE policy='extract'")) > 0 {
		t.Error("storage reservation survived")
	}
}
