package server

import (
	"encoding/json"
	"encoding/xml"
	"net/url"
	"strings"
	"testing"
)

func TestWebDAVDriveNames(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	pass := f.mountPassword(false).Password
	rename := func(name string) {
		t.Helper()
		f.postWhenStorageIdle("admin/volume", object{"id": f.vid, "name": name, "root": canonical(f.dir)})
	}
	const label = "Café & Film #1"
	rename(label)
	const base = "/Caf%C3%A9%20&%20Film%20%231/"
	id := "/" + f.vid + "/"
	find := func(path string) string {
		t.Helper()
		return f.dav(pass, "PROPFIND", path, "", 207, "Depth", "1").Body.String()
	}
	for _, path := range []string{"/", base, id} {
		res := find(path)
		href := base
		if path == id {
			href = id
		}
		if !strings.Contains(res, "<displayname>Café &amp; Film #1</displayname>") ||
			!strings.Contains(res, "<href>"+strings.ReplaceAll(href, "&", "&amp;")+"</href>") ||
			path != id && strings.Contains(res, f.vid) {
			t.Fatalf("PROPFIND %s: %s", path, res)
		}
	}
	file := base + "file"
	f.dav(pass, "PUT", file, "original", 201)
	if got := f.dav(pass, "GET", "/Cafe%CC%81%20%26%20Film%20%231/file", "", 200).Body.String(); got != "original" {
		t.Fatal(got)
	}
	lock := f.dav(pass, "LOCK", file, davExclusive, 200)
	token := lock.Header().Get("Lock-Token")
	var prop davDiscovery
	check(xml.Unmarshal(lock.Body.Bytes(), &prop))
	if prop.Active == nil || prop.Active.Root.Href != file {
		t.Fatal(lock.Body)
	}
	f.restart()
	list := find(base)
	if strings.Contains(list, f.vid) || !strings.Contains(list, "<activelock>") || !strings.Contains(find(id), "<href>"+id+"file</href>") {
		t.Fatal(list)
	}
	f.dav(pass, "PUT", id+"file", "blocked", 423)
	f.dav(pass, "COPY", file, "", 201, "Destination", id+"temp")
	f.dav(pass, "MOVE", id+"temp", "", 204, "Destination", base+"file", "Overwrite", "T", "If", "<"+file+"> ("+token+")")
	rename("Renamed")
	f.dav(pass, "GET", file, "", 403)
	f.dav(pass, "PUT", "/Renamed/file", "blocked", 423)
	f.dav(pass, "UNLOCK", "/Renamed/file", "", 204, "Lock-Token", token)
	f.dav(pass, "GET", id+"file", "", 200)
}

func TestWebDAVDriveScope(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	home := f.home()
	for _, name := range []string{"api", "Settings", "Private files", "photos", "Photos", "Photo/s", "Photo:s", f.vid} {
		f.postWhenStorageIdle("admin/volume", object{"name": name, "root": t.TempDir()})
	}
	var me struct{ Volumes []volume }
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
	var all mountPassword
	check(json.Unmarshal(f.call("POST", "devices", object{"label": "All drives"}, 200).Body.Bytes(), &all))
	only := f.mountPassword(false).Password
	root := f.dav(only, "PROPFIND", "/", "", 207).Body.String()
	seen := map[string]bool{}
	for _, v := range me.Volumes {
		path := v.WebDAVPath
		name := checked(url.PathUnescape(strings.Trim(path, "/")))
		key := foldPath(name)
		if !safeName(name) || mountDriveID(key) || seen[key] || key == "api" || key == "settings" ||
			(v.ID == home) != (name == homeName) {
			t.Fatalf("unexpected name %q for %q", name, v.Name)
		}
		seen[key] = true
		f.dav(all.Password, "PUT", path+"test", v.ID, 201)
		if got := f.dav(all.Password, "GET", "/"+v.ID+"/test", "", 200).Body.String(); got != v.ID {
			t.Fatalf("%s resolved to the wrong drive", path)
		}
		if v.ID == f.vid {
			f.dav(only, "GET", path+"test", "", 200)
			if !strings.Contains(root, "<displayname>"+name+"</displayname>") {
				t.Fatal(root)
			}
		} else {
			f.dav(only, "GET", path+"test", "", 403)
		}
	}
	if len(seen) != 10 || strings.Count(root, "<response>") != 2 {
		t.Fatal(seen, root)
	}
	f.dav(all.Password, "MOVE", "/Private%20files/test", "", 403, "Destination", "/photos/other")
	f.dav(all.Password, "PROPFIND", "/api/v1/files", "", 403)
	f.dav(all.Password, "PROPFIND", "/settings/account", "", 403)
}
