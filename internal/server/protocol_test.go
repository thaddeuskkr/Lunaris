package server

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

type mountPassword struct{ ID, Password string }

func (f *fixture) mountPassword(readonly bool) mountPassword {
	var d mountPassword
	check(json.Unmarshal(f.call("POST", "devices", object{"volume": f.vid, "label": "Test mount", "readonly": readonly}, 200).Body.Bytes(), &d))
	return d
}

func TestMountOptIn(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "")
	t.Setenv("LUNARIS_SFTP_LISTEN", "")
	f := setup(t)
	if len(f.s.protocolInfo()) != 0 {
		t.Fatal("Mounted protocols enabled by default")
	}
	t.Setenv("LUNARIS_WEBDAV", "1")
	t.Setenv("LUNARIS_PUBLIC_URL", "https://drive.example")
	t.Setenv("LUNARIS_DAV_PROXY", "192.0.2.1")
	f.restart()
	call := func(peer, proto string, want int) {
		t.Helper()
		r := httptest.NewRequest("OPTIONS", "http://drive.example/", nil)
		r.Header.Set("X-Forwarded-Proto", proto)
		r.RemoteAddr = peer
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want || (w.Header().Get("WWW-Authenticate") != "") != (want == 401) {
			t.Fatal(w.Code, w.Header())
		}
	}
	call("192.0.2.2:1234", "https", 403)
	call("192.0.2.1:1234", "http", 403)
	call("192.0.2.1:1234", "https", 401)
}

func TestWebDAV(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	t.Setenv("LUNARIS_DAV_PROXY", "")
	f := setup(t)
	writer, read := f.mountPassword(false), f.mountPassword(true)
	srv := httptest.NewServer(f.s)
	defer srv.Close()
	base := "/" + f.vid + "/"
	call := func(secret, method, uri, body string, want int, headers ...string) (string, http.Header) {
		t.Helper()
		req, e := http.NewRequest(method, srv.URL+uri, strings.NewReader(body))
		check(e)
		req.SetBasicAuth("lunaris", secret)
		for i := 0; i < len(headers); i += 2 {
			req.Header.Set(headers[i], headers[i+1])
		}
		res, e := srv.Client().Do(req)
		check(e)
		defer res.Body.Close()
		b, e := io.ReadAll(res.Body)
		check(e)
		if res.StatusCode != want {
			t.Fatalf("%s %s: got %d want %d %s", method, uri, res.StatusCode, want, b)
		}
		return string(b), res.Header
	}
	rw, ro := writer.Password, read.Password
	call("a long test secret", "OPTIONS", "/", "", 401)
	call(rw, "OPTIONS", "/", "", 200)
	call(rw, "PROPFIND", "/", "", 403, "Depth", "infinity")
	call(rw, "PROPFIND", "/", "", 403, "Origin", "https://other.example")
	resp, _ := call(rw, "PROPFIND", "/", "", 207, "Depth", "1")
	var multistatus struct {
		XMLName   xml.Name      `xml:"DAV: multistatus"`
		Responses []davResponse `xml:"response"`
	}
	check(xml.Unmarshal([]byte(resp), &multistatus))
	if len(multistatus.Responses) != 2 || multistatus.Responses[0].Href != "/" || multistatus.Responses[1].Href != "/Shared%20storage/" || strings.Contains(resp, f.dir) {
		t.Fatal(resp)
	}
	if f.s.protocolInfo()["webdav"] != "/" {
		t.Fatal("incorrect connection address")
	}
	for _, p := range []string{"/dav/", "/dav" + base, "/api/v1/files", "/settings/account", "/assets/main.js"} {
		_, headers := call(rw, "PROPFIND", p, "", 403)
		if headers.Get("DAV") != "" || headers.Get("WWW-Authenticate") != "" {
			t.Fatalf("unexpected DAV handler on %s", p)
		}
	}
	call(rw, "GET", "/dav/"+f.vid+"/moved", "", 404)
	call(ro, "MKCOL", base+"folder", "", 403)
	call(rw, "MKCOL", base+"folder", "", 201)
	call(rw, "PUT", base+".lunaris-homes/private", "secret", 400)
	call(rw, "PUT", base+"../outside", "secret", 400)
	call(rw, "PUT", base+"folder/test%20%26%20file", "initial", 201)
	call(ro, "PUT", base+"folder/test%20%26%20file", "changed", 403)
	file := base + "folder/test%20%26%20file"
	got, h := call(ro, "GET", file, "", 206, "Range", "bytes=2-4")
	if got != "iti" || h.Get("ETag") == "" || !strings.Contains(h.Get("Content-Security-Policy"), "sandbox") {
		t.Fatal(got, h)
	}
	etag := h.Get("ETag")
	call(rw, "PUT", file, "bad", 412, "If-Match", `"wrong"`)
	call(rw, "PUT", file, "bad", 412, "If-None-Match", "*")
	call(rw, "PUT", file, "updated", 204, "If-Match", etag)
	call(rw, "PUT", file, "lost", 412, "If-Match", etag)
	body := `<D:propfind xmlns:D="DAV:" xmlns:Z="urn:other"><D:prop><D:displayname/><D:getetag/><Z:custom/></D:prop></D:propfind>`
	resp, _ = call(rw, "PROPFIND", base+"folder/", body, 207, "Depth", "1")
	if !strings.Contains(resp, "test &amp; file") || !strings.Contains(resp, "404 Not Found") {
		t.Fatal(resp)
	}
	if got, _ = call(rw, "GET", file, "", 200); got != "updated" {
		t.Fatal(got)
	}
	call(rw, "COPY", file, "", 400, "Destination", "https://other.example/elsewhere")
	call(rw, "COPY", file, "", 201, "Destination", srv.URL+base+"copy")
	call(rw, "MOVE", file, "", 412, "Destination", base+"copy")
	call(rw, "MOVE", file, "", 201, "Destination", base+"moved")
	call(rw, "DELETE", base+"folder", "", 204)
	call(ro, "DELETE", base+"moved", "", 403)
	check(os.Symlink(f.file("moved"), f.file("alias")))
	call(rw, "GET", base+"alias", "", 403)
	call(rw, "PUT", base+"alias", "data", 403)
	if got, _ = call(rw, "GET", base+"moved", "", 200); got != "updated" {
		t.Fatal(got)
	}
	call(rw, "DELETE", base, "", 403)
	f.call("DELETE", "devices/"+writer.ID, nil, 200)
	call(rw, "GET", base+"moved", "", 401)
}

func TestWebDAVDSStore(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	secret := f.mountPassword(false).Password
	base := "/" + f.vid + "/photos/"
	target := base + ".DS_Store"
	f.dav(secret, "MKCOL", base, "", 201)
	f.dav(secret, "PUT", "/Shared%20storage/photos/%2eDS_Store", "metadata", 403)
	f.dav(secret, "LOCK", target, davExclusive, 403)
	f.dav(secret, "GET", target, "", 404)
	for _, name := range []string{".env", ".gitignore", "._photo.jpg", ".DS_Store.bak"} {
		f.dav(secret, "PUT", base+name, "data", 201)
	}
	for _, method := range []string{"COPY", "MOVE"} {
		f.dav(secret, method, base+".env", "", 403, "Destination", "/Shared%20storage/photos/%2EDS_Store")
	}
	if got := f.dav(secret, "GET", base+".env", "", 200).Body.String(); got != "data" {
		t.Fatal("failed rename damaged the source")
	}
	// An existing file remains accessible, including one created through the web API.
	f.call("POST", "files", f.op("create", "photos/.DS_Store"), 200)
	f.dav(secret, "PUT", target, "changed", 403)
	f.dav(secret, "MOVE", base+".env", "", 403, "Destination", target, "Overwrite", "T")
	if got := f.dav(secret, "GET", target, "", 200).Body.Len(); got != 0 {
		t.Fatal("existing metadata changed")
	}
	f.dav(secret, "DELETE", target, "", 204)
	f.dav(secret, "GET", target, "", 404)
}

func TestWebDAVDSStoreSettings(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	secret := f.mountPassword(false).Password
	target := "/" + f.vid + "/.DS_Store"
	const endpoint = "admin/settings"
	current := func() object {
		var view struct{ Settings object }
		check(json.Unmarshal(f.call("GET", endpoint, nil, 200).Body.Bytes(), &view))
		return view.Settings
	}
	cfg := current()
	if cfg["WebDAVBlockDSStore"] != true {
		t.Fatal("expected blocking by default")
	}
	cfg["WebDAVBlockDSStore"] = "false"
	f.call("PUT", endpoint, cfg, 400)
	cfg["WebDAVBlockDSStore"] = false
	f.call("PUT", endpoint, cfg, 200)
	f.call("PUT", endpoint, cfg, 409)
	f.dav(secret, "PUT", target, "saved", 201)
	cfg = current()
	delete(cfg, "WebDAVBlockDSStore")
	f.call("PUT", endpoint, cfg, 200)
	f.restart()
	if current()["WebDAVBlockDSStore"] != false {
		t.Fatal("legacy client or restart lost the saved setting")
	}
	f.dav(secret, "PUT", target, "updated", 204)

	// A setting change during a streamed PUT must still prevent publication.
	m := mount{f.s, secret}
	w := m.newWriter(t.Context(), target, mountWriteOptions{create: true, truncate: true, size: 3, dav: &davRequest{}})
	_, err := w.Write([]byte("new"))
	check(err)
	cfg = current()
	cfg["WebDAVBlockDSStore"] = true
	f.call("PUT", endpoint, cfg, 200)
	if w.Close() == nil || f.dav(secret, "GET", target, "", 200).Body.String() != "updated" {
		t.Fatal("in-flight PUT replaced metadata after blocking was enabled")
	}
	run(f.s.db, "UPDATE settings SET value=json_remove(value,'$.WebDAVBlockDSStore') WHERE key='runtime'")
	f.restart()
	if current()["WebDAVBlockDSStore"] != true {
		t.Fatal("upgrade did not enable blocking")
	}
	f.dav(secret, "PUT", target, "new", 403)
}

func TestMountedWrites(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	t.Setenv("LUNARIS_DAV_PROXY", "")
	f := setup(t)
	d := f.mountPassword(false)
	m := mount{f.s, d.Password}
	name := "/" + f.vid + "/item"
	open := func() *mountWriter {
		return m.newWriter(context.Background(), name, mountWriteOptions{create: true, truncate: true, size: -1})
	}
	w := open()
	if _, err := w.ReadAt(make([]byte, 1), 0); err == nil {
		t.Fatal("read on write-only handle")
	}
	_, e := w.WriteAt([]byte("xyz"), 3)
	check(e)
	_, e = w.WriteAt([]byte("abc"), 0)
	check(e)
	check(w.Close())
	assert := func(want string) {
		t.Helper()
		data, e := os.ReadFile(f.file("item"))
		check(e)
		if string(data) != want {
			t.Fatalf("got %q want %q", data, want)
		}
		if len(f.s.rows("SELECT 1 FROM uploads WHERE state IN ('guest','active','publishing')")) != 0 {
			t.Fatal("staging reservation leaked")
		}
	}
	assert("abcxyz")
	w = m.newWriter(t.Context(), name, mountWriteOptions{readable: true, size: -1})
	buf := make([]byte, 3)
	_, e = w.ReadAt(buf, 3)
	check(e)
	if string(buf) != "xyz" {
		t.Fatal("incorrect staging read", buf)
	}
	w.TransferError(io.ErrUnexpectedEOF)
	if w.Close() == nil {
		t.Fatal("interrupted writer reported success")
	}
	assert("abcxyz")
	w = open()
	_, e = w.WriteAt([]byte("corrupt"), 0)
	check(e)
	_, e = w.file.WriteAt([]byte("X"), 1)
	check(e)
	if w.Close() == nil {
		t.Fatal("damaged staging data published")
	}
	assert("abcxyz")
	w = open()
	_, e = w.WriteAt([]byte("incomplete"), 10)
	check(e)
	if w.Close() == nil {
		t.Fatal("sparse upload published")
	}
	assert("abcxyz")
	w = open()
	_, e = w.WriteAt([]byte("stale"), 0)
	check(e)
	check(os.WriteFile(f.file("item"), []byte("concurrent"), 0600))
	if w.Close() == nil {
		t.Fatal("concurrent replacement lost")
	}
	assert("concurrent")
	run(f.s.db, "UPDATE volumes SET quota=16 WHERE id=?", f.vid)
	w = open()
	_, e = w.WriteAt([]byte("large enough"), 0)
	if e == nil || w.Close() == nil {
		t.Fatal("quota exceeded")
	}
	assert("concurrent")
	run(f.s.db, "UPDATE volumes SET quota=0 WHERE id=?", f.vid)
	req := httptest.NewRequest("PUT", "http://localhost"+name, strings.NewReader("truncated"))
	req.ContentLength = 20
	req.RemoteAddr = "127.0.0.1:9876"
	req.SetBasicAuth("lunaris", d.Password)
	res := httptest.NewRecorder()
	f.s.ServeHTTP(res, req)
	if res.Code != 400 {
		t.Fatal("truncated PUT", res.Code)
	}
	assert("concurrent")
	w = open()
	_, e = w.WriteAt([]byte("revoked"), 0)
	check(e)
	f.call("DELETE", "devices/"+d.ID, nil, 200)
	if w.Close() == nil {
		t.Fatal("revoked upload published")
	}
	assert("concurrent")
}

func (f *fixture) dialSFTP(secret string) (*ssh.Client, error) {
	return ssh.Dial("tcp", f.s.protocols.listener.Addr().String(), &ssh.ClientConfig{User: "lunaris", Auth: []ssh.AuthMethod{ssh.Password(secret)}, HostKeyCallback: ssh.FixedHostKey(f.s.sftpSigner().PublicKey()), Timeout: 5 * time.Second})
}

func TestSFTPDriveNames(t *testing.T) {
	t.Setenv("LUNARIS_SFTP_LISTEN", "127.0.0.1:0")
	t.Setenv("LUNARIS_WEBDAV", "")
	f := setup(t)
	home := f.home()
	for _, name := range []string{"Photos", "photos", "Café & Film #1", "Private files"} {
		f.postWhenStorageIdle("admin/volume", object{"name": name, "root": t.TempDir()})
	}
	var all mountPassword
	check(json.Unmarshal(f.call("POST", "devices", object{"label": "All drives"}, 200).Body.Bytes(), &all))
	conn := checked(f.dialSFTP(all.Password))
	defer conn.Close()
	client := checked(sftp.NewClient(conn))
	defer client.Close()

	var me struct{ Volumes []volume }
	check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
	entries := checked(client.ReadDir("/"))
	if len(entries) != 6 || len(entries) != len(me.Volumes) {
		t.Fatal(entries, me.Volumes)
	}
	paths := map[string]bool{}
	for _, entry := range entries {
		paths["/"+entry.Name()+"/"] = true
	}
	for _, v := range me.Volumes {
		if !paths[v.SFTPPath] || v.WebDAVPath != "" || (v.ID == home) != (v.SFTPPath == "/Private files/") {
			t.Fatal(v.Name, v.SFTPPath, paths)
		}
		if v.Name == "Café & Film #1" && v.SFTPPath != "/Café & Film #1/" {
			t.Fatal(v.SFTPPath)
		}
		check(client.Mkdir(v.SFTPPath + "folder"))
		if !checked(client.Stat("/" + v.ID + "/folder")).IsDir() {
			t.Fatal(v.SFTPPath)
		}
	}
	if client.Rename("/Private files/folder", "/Photos/moved") == nil {
		t.Fatal("cross-drive rename succeeded")
	}

	// An open handle stays on the original drive, while new paths use the
	// latest names without having to reconnect the SFTP session.
	file := checked(client.Create("/Shared storage/file"))
	f.postWhenStorageIdle("admin/volume", object{"id": f.vid, "name": "Renamed", "root": canonical(f.dir)})
	_, err := file.Write([]byte("data"))
	check(err)
	check(file.Close())
	if _, err := client.Stat("/Shared storage/file"); err == nil {
		t.Fatal("old name still resolves")
	}
	for _, base := range []string{"/Renamed/", "/" + f.vid + "/"} {
		if checked(client.Stat(base+"file")).Size() != 4 {
			t.Fatal(base)
		}
	}
}

func TestSFTP(t *testing.T) {
	t.Setenv("LUNARIS_SFTP_LISTEN", "127.0.0.1:0")
	t.Setenv("LUNARIS_WEBDAV", "1")
	f := setup(t)
	f.home()
	d, ro := f.mountPassword(false), f.mountPassword(true)
	fingerprint := f.s.protocols.fingerprint
	f.restart()
	if f.s.protocols.fingerprint != fingerprint || !strings.HasPrefix(fingerprint, "SHA256:") {
		t.Fatal("SSH identity changed")
	}
	dial := f.dialSFTP
	if bad, e := dial("a long test secret"); e == nil {
		bad.Close()
		t.Fatal("accepted account password")
	}
	conn, e := dial(d.Password)
	check(e)
	defer conn.Close()
	client, e := sftp.NewClient(conn)
	check(e)
	defer client.Close()
	entries, e := client.ReadDir("/")
	check(e)
	if len(entries) != 1 || entries[0].Name() != "Shared storage" {
		t.Fatal(entries)
	}
	base := "/Shared storage/"
	legacy := "/" + f.vid + "/"
	metadata := checked(client.Create(base + ".DS_Store"))
	_, e = metadata.Write([]byte("metadata"))
	check(e)
	check(metadata.Close())
	if got := f.dav(d.Password, "GET", legacy+".DS_Store", "", 200).Body.String(); got != "metadata" {
		t.Fatal("SFTP could not write Finder metadata")
	}
	check(client.Remove(base + ".DS_Store"))
	if _, err := client.ReadDir("/Private files"); err == nil {
		t.Fatal("drive-scoped app password listed private files")
	}
	check(client.Mkdir(base + "folder"))
	dst := base + "folder/test.dat"
	fh, e := client.Create(dst)
	check(e)
	data := bytes.Repeat([]byte("uploaded bytes"), 240000)
	_, e = fh.Write(data)
	check(e)
	if _, err := os.Stat(f.file("folder/test.dat")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("staging file visible")
	}
	check(fh.Close())
	if client.RemoveDirectory(base+"folder") == nil {
		t.Fatal("non-empty directory removed")
	}
	lock := f.dav(d.Password, "LOCK", legacy+"folder/test.dat", davExclusive, 200).Header().Get("Lock-Token")
	if _, err := client.Create(dst); err == nil || client.Remove(dst) == nil || client.Rename(base+"folder", base+"other") == nil {
		t.Fatal("SFTP changed a WebDAV-locked file")
	}
	f.dav(d.Password, "UNLOCK", legacy+"folder/test.dat", "", 204, "Lock-Token", lock)
	if client.Symlink(dst, base+"alias") == nil {
		t.Fatal("symlink created")
	}
	if _, err := client.Create(base + ".lunaris-private"); err == nil {
		t.Fatal("reserved name accepted")
	}
	check(client.Rename(dst, legacy+"finished"))
	check(client.RemoveDirectory(base + "folder"))
	fh, e = client.OpenFile(base+"finished", os.O_WRONLY|os.O_APPEND)
	check(e)
	_, e = fh.Write([]byte("end"))
	check(e)
	check(fh.Close())
	fh, e = client.Open(legacy + "finished")
	check(e)
	got, e := io.ReadAll(fh)
	check(e)
	if !bytes.Equal(got, append(data, "end"...)) {
		t.Fatalf("readback mismatch %d", len(got))
	}
	readConn, e := dial(ro.Password)
	check(e)
	defer readConn.Close()
	readClient, e := sftp.NewClient(readConn)
	check(e)
	defer readClient.Close()
	if readClient.Remove(base+"finished") == nil {
		t.Fatal("read-only delete")
	}
	if _, err := readClient.Create(base + "readonly"); err == nil {
		t.Fatal("read-only create")
	}
	unfinished, e := client.Create(base + "unfinished")
	check(e)
	_, e = unfinished.Write([]byte("partial"))
	check(e)
	f.call("DELETE", "devices/"+d.ID, nil, 200)
	if _, err := fh.ReadAt(make([]byte, 5), 0); err == nil {
		t.Fatal("revoked handle still readable")
	}
	if _, err := client.ReadDir("/"); err == nil {
		t.Fatal("revoked session still readable")
	}
	if unfinished.Close() == nil {
		t.Fatal("revoked upload published")
	}
	_ = fh.Close()
	crash, e := dial(f.mountPassword(false).Password)
	check(e)
	crashClient, e := sftp.NewClient(crash)
	check(e)
	part, e := crashClient.Create(base + "dropped")
	check(e)
	_, e = part.Write([]byte("interrupted"))
	check(e)
	check(crash.Close())
	for range 100 {
		if len(f.s.protocols.writers) == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if len(f.s.protocols.writers) > 0 {
		t.Fatal("leaked SFTP write handle")
	}
	for _, p := range []string{"unfinished", "dropped"} {
		if _, err := os.Lstat(f.file(p)); !errors.Is(err, fs.ErrNotExist) {
			t.Fatal("incomplete file visible", p)
		}
	}
	parts, _ := filepath.Glob(f.file(".lunaris-part-*"))
	if len(parts) > 0 {
		t.Fatal("staging files left behind")
	}
}

func TestMountGrantsAndRetention(t *testing.T) {
	t.Setenv("LUNARIS_WEBDAV", "1")
	t.Setenv("LUNARIS_DAV_PROXY", "")
	f := setup(t)
	admin := f.cookie
	uid := f.post("admin/user", object{"name": "mounted", "password": "reader password"})
	f.call("POST", "admin/grant", object{"principal": uid, "id": f.vid, "rights": All}, 200)
	check(os.MkdirAll(f.file("Area/Private"), 0700))
	check(os.WriteFile(f.file("Area/Private/secret"), []byte("secret"), 0600))
	check(os.WriteFile(f.file("Area/.hidden"), []byte("hidden"), 0600))
	rules := driveRules{Retention: 7, Organize: "day", HideHidden: true, MinSize: 2, MaxSize: 16, Folders: []folderRule{
		{Principal: uid, Path: "Area/Private", Rights: 0},
		{Principal: uid, Path: "Area/Frozen", Rights: List | Read | Write | Move},
		{Principal: uid, Path: "Area/Locked", Rights: List | Read | Write | Delete},
	}}
	f.call("PUT", "rules?volume="+f.vid, rules, 200)
	f.cookie = f.call("POST", "login", object{"name": "mounted", "password": "reader password"}, 200).Result().Cookies()[0].Value
	device := f.mountPassword(false)
	call := func(secret, method, p, data string, want int, to ...string) string {
		t.Helper()
		r := httptest.NewRequest(method, "https://files.example/"+p, strings.NewReader(data))
		r.SetBasicAuth("lunaris", secret)
		if len(to) > 0 {
			r.Header.Set("Destination", "/"+to[0])
		}
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: expected %d, got %d %s", method, p, want, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	area := f.vid + "/Area/"
	pass := device.Password
	if result := call(pass, "PROPFIND", area, "", 207); strings.Contains(result, "Private") || strings.Contains(result, "hidden") {
		t.Fatal("restricted entry visible")
	}
	call(pass, "GET", area+"Private/secret", "", 403)
	call(pass, "PUT", area+"Private/new", "data", 403)
	call(pass, "PUT", area+"small", "x", 413)
	call(pass, "PUT", area+"big", strings.Repeat("a", 17), 413)
	call(pass, "PUT", area+"Frozen", "data", 201)
	call(pass, "PUT", area+"Frozen", "edit", 403)
	davArea := "/" + area
	f.dav(pass, "LOCK", davArea+"Private/secret", davExclusive, 403)
	f.dav(pass, "LOCK", davArea+"small", davExclusive, 413)
	lock := f.dav(pass, "LOCK", davArea+"Frozen", davExclusive, 200).Header().Get("Lock-Token")
	f.dav(pass, "PUT", davArea+"Frozen", "edit", 403, "If", "("+lock+")")
	f.dav(pass, "UNLOCK", davArea+"Frozen", "", 204, "Lock-Token", lock)
	f.dav(pass, "MOVE", davArea+".hidden", "", 403, "Destination", davArea+"Frozen", "Overwrite", "T")
	check(os.WriteFile(f.file("Area/replacement"), []byte("edit"), 0600))
	f.dav(pass, "MOVE", davArea+"replacement", "", 403, "Destination", davArea+"Frozen", "Overwrite", "T")
	check(os.Remove(f.file("Area/replacement")))
	call(pass, "PUT", area+"Locked", "data", 201)
	call(pass, "MOVE", area+"Locked", "", 403, area+"destination")
	call(pass, "DELETE", area, "", 403)
	call(pass, "MOVE", area+"Frozen", "", 201, area+"moved")
	call(pass, "PUT", area+"moved", "changed", 204)
	call(pass, "DELETE", area+"moved", "", 204)
	if rows := f.s.rows("SELECT kind,size FROM retained WHERE vid=? AND actor=? AND state='stored' ORDER BY kind", f.vid, uid); len(rows) != 2 || rows[0]["kind"] != "trash" || rows[0]["size"] != int64(7) || rows[1]["kind"] != "version" || rows[1]["size"] != int64(4) {
		t.Fatal(rows)
	}
	// Staged writes are re-authorized if an administrator restricts this path.
	m := mount{f.s, pass}
	w := m.newWriter(t.Context(), "/"+area+"new", mountWriteOptions{create: true, truncate: true, size: -1})
	_, e := w.WriteAt([]byte("data"), 0)
	check(e)
	if w.reserved != 4 {
		t.Fatalf("expected exact reservation near the size limit, got %d", w.reserved)
	}
	f.cookie = admin
	rules.Revision = 1
	rules.Folders = append(rules.Folders, folderRule{Principal: uid, Path: "Area/new", Rights: List | Read})
	f.call("PUT", "rules?volume="+f.vid, rules, 200)
	if w.Close() == nil {
		t.Fatal("folder access reduction ignored")
	}
	if len(f.s.rows("SELECT 1 FROM uploads WHERE state IN ('active','guest')")) > 0 {
		t.Fatal("aborted write still reserved")
	}
	var personal string
	check(f.s.db.QueryRow("SELECT vid FROM homes WHERE uid=?", uid).Scan(&personal))
	call(pass, "PUT", personal+"/file", "data", 403)
	var home mountPassword
	f.cookie = f.call("POST", "login", object{"name": "mounted", "password": "reader password"}, 200).Result().Cookies()[0].Value
	check(json.Unmarshal(f.call("POST", "devices", object{"volume": personal, "label": "Personal mount"}, 200).Body.Bytes(), &home))
	call(home.Password, "PUT", personal+"/file", "private", 201)
	if call(home.Password, "GET", personal+"/file", "", 200) != "private" {
		t.Fatal("private file unreadable")
	}
	call(home.Password, "GET", area+"Locked", "", 403)
	// Retained bytes still count against drive quota.
	run(f.s.db, "UPDATE volumes SET quota=30 WHERE id=?", f.vid)
	call(pass, "PUT", area+"full", "more", 413)
}
