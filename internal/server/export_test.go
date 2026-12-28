package server

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"io"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/ulikunitz/xz"
)

func TestArchiveFormats(t *testing.T) {
	f := setup(t)
	check(os.MkdirAll(f.file("folder/empty"), 0750))
	data := bytes.Repeat([]byte("Lunaris\n"), 38000)
	check(os.WriteFile(f.file("folder/notes.txt"), data, 0600))
	check(os.WriteFile(f.file("folder/.lunaris-private"), data, 0600))
	check(os.Symlink(f.file("folder/notes.txt"), f.file("folder/link")))
	spec := object{"volume": f.vid, "paths": []string{"folder/notes.txt", "folder", "folder"}}
	for _, format := range []string{"zip", "tar", "tar.gz", "tar.xz"} {
		t.Run(format, func(t *testing.T) {
			spec["format"] = format
			for _, ticket := range []bool{false, true} {
				var res *httptest.ResponseRecorder
				if ticket {
					id := f.post("archives", spec)
					res = f.call("GET", "archives/"+id, nil, 200)
				} else {
					res = f.call("POST", "archive", spec, 200)
				}
				if res.Header().Get("Content-Type") != archiveType(format) || !strings.Contains(res.Header().Get("Content-Disposition"), "Lunaris."+format) {
					t.Fatal(res.Header())
				}
				var names []string
				var contents []byte
				var src io.Reader = res.Body
				switch format {
				case "zip":
					z, e := zip.NewReader(bytes.NewReader(res.Body.Bytes()), int64(res.Body.Len()))
					check(e)
					for _, file := range z.File {
						names = append(names, file.Name)
						if !file.FileInfo().IsDir() {
							r, e := file.Open()
							check(e)
							contents, e = io.ReadAll(r)
							check(e)
							check(r.Close())
						}
					}
				case "tar.gz":
					g, e := gzip.NewReader(src)
					check(e)
					defer g.Close()
					src = g
				case "tar.xz":
					x, e := xz.NewReader(src)
					check(e)
					src = x
				}
				if format != "zip" {
					a := tar.NewReader(src)
					for {
						h, e := a.Next()
						if e == io.EOF {
							break
						}
						check(e)
						names = append(names, h.Name)
						if h.Uid != 0 || h.Gid != 0 || h.Uname != "" || h.Gname != "" || h.Linkname != "" {
							t.Fatal("host metadata leaked")
						}
						if h.Typeflag == tar.TypeReg {
							contents, e = io.ReadAll(a)
							check(e)
						}
					}
					_, e := io.Copy(io.Discard, src)
					check(e)
				}
				slices.Sort(names)
				if !slices.Equal(names, []string{"folder/", "folder/empty/", "folder/notes.txt"}) || !bytes.Equal(contents, data) {
					t.Fatal("archive mismatch", names)
				}
			}
		})
	}
	spec["format"] = "unavailable"
	for _, route := range []string{"archive", "archives"} {
		f.call("POST", route, spec, 400)
	}
	spec["format"] = "tar"
	id := f.post("archives", spec)
	run(f.s.db, "UPDATE archives SET expires=0")
	f.call("GET", "archives/"+id, nil, 404)
}
