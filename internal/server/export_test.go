package server

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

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

func TestFolderFeed(t *testing.T) {
	f := setup(t)
	check(os.MkdirAll(f.file("News & notes/sub"), 0750))
	for _, file := range []string{"sub/recursive.txt", ".hidden", ".lunaris-internal", "report & <latest>.txt"} {
		check(os.WriteFile(f.file("News & notes/"+file), []byte("file contents"), 0600))
	}
	check(os.Symlink(f.file("News & notes"), f.file("News & notes/alias")))
	for i := range 102 {
		name := f.file(fmt.Sprintf("News & notes/%03d.txt", i))
		check(os.WriteFile(name, nil, 0600))
		mt := time.Unix(1700000000+int64(i), 0)
		check(os.Chtimes(name, mt, mt))
	}
	feed := "feed?volume=" + f.vid + "&path=News+%26+notes"
	read, write := f.mountPassword(true), f.mountPassword(false)
	get := func(d mountPassword, etag string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("GET", "https://files.example/api/v1/"+feed, nil)
		if d.Password != "" {
			r.SetBasicAuth("lunaris", d.Password)
		}
		r.Header.Set("If-None-Match", etag)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("feed expected %d got %d %s", want, w.Code, w.Body.String())
		}
		return w
	}
	if get(mountPassword{}, "", 401).Header().Get("WWW-Authenticate") == "" {
		t.Fatal("no auth challenge")
	}
	get(write, "", 403)
	out := get(read, "", 200)
	var rss folderRSS
	check(xml.Unmarshal(out.Body.Bytes(), &rss))
	if !strings.HasPrefix(out.Header().Get("Content-Type"), "application/rss+xml") || len(rss.Items) != 100 || rss.Items[0].Title != "report & <latest>.txt" || rss.Items[1].Title != "101.txt" || rss.Items[99].Title != "003.txt" {
		t.Fatal(rss.Title, len(rss.Items))
	}
	if rss.Items[0].GUID.Permalink || rss.Items[0].GUID.ID == "" || !strings.HasPrefix(rss.Items[0].Link, f.s.Config.URL+"/item/") {
		t.Fatal(rss.Items[0])
	}
	for _, unsafe := range []string{"recursive.txt", ".hidden", ".lunaris", "alias", "file contents", read.Password, f.dir} {
		if strings.Contains(out.Body.String(), unsafe) {
			t.Fatal("unexpected feed metadata")
		}
	}
	etag := out.Header().Get("ETag")
	if etag == "" {
		t.Fatal("missing etag")
	}
	get(read, etag, http.StatusNotModified)
	f.call("GET", feed, nil, 200)
	f.call("GET", feed+"&token=forbidden", nil, 400)
	check(os.WriteFile(f.file("News & notes/report & <latest>.txt"), []byte("revised"), 0600))
	if get(read, etag, 200).Header().Get("ETag") == etag {
		t.Fatal("unchanged feed after write")
	}
	f.call("DELETE", "devices/"+read.ID, nil, 200)
	get(read, etag, 401)
}
