package server

import (
	"bufio"
	"encoding/json"
	"net"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func (f *fixture) testReader(name string) (string, string) {
	id := f.post("admin/user", object{"name": name, "email": name + "@example.test", "password": "reader-secret"})
	cookie := f.call("POST", "login", object{"name": name, "password": "reader-secret"}, 200).Result().Cookies()[0].Value
	return id, cookie
}
func (f *fixture) shareItem(vid, recipient string, rights int) string {
	var page struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+vid, nil, 200).Body.Bytes(), &page))
	fid := page.Items[0].ID
	f.call("POST", "direct-shares", object{"ids": []string{fid}, "recipients": []string{recipient}, "rights": map[string]int{recipient: rights}}, 200)
	var id string
	check(f.s.db.QueryRow("SELECT id FROM direct_shares WHERE fid=? AND recipient=?", fid, recipient).Scan(&id))
	return id
}

func TestDirectSharePermissions(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	reader, cookie := f.testReader("reader")
	next, other := f.testReader("next")
	check(os.MkdirAll(f.file("folder/dest"), 0700))
	check(os.WriteFile(f.file("folder/a.txt"), []byte("hi"), 0600))
	id := f.shareItem(f.vid, reader, directView)
	route := "direct-shares/" + id
	f.cookie = cookie
	move := object{"op": "move", "path": "a.txt", "to": "dest/b.txt"}
	f.call("POST", route+"/action", move, 403)
	f.call("PUT", route+"/content?name=b.txt", []byte("hi"), 403)
	f.call("PUT", route, object{"rights": directAll}, 404)
	f.call("POST", "share-users", object{"via": id, "query": "next"}, 403)
	f.cookie = admin
	f.call("PUT", route, object{"rights": directAll | 64}, 403)
	f.call("PUT", route, object{"rights": directAll}, 200)
	f.cookie = cookie
	f.call("POST", route+"/action", object{"op": "move", "path": "a.txt", "to": "../x"}, 400)
	f.call("POST", route+"/action", move, 200)
	f.call("POST", route+"/action", object{"op": "mkdir", "to": "more"}, 200)
	f.call("PUT", route+"/content?path=more&name=b.txt", []byte("new"), 200)
	f.call("GET", route+"/download?path=more/b.txt", nil, 200)
	f.call("POST", route+"/action", object{"op": "delete", "path": "dest/b.txt"}, 200)
	f.call("POST", "direct-shares", object{"via": id, "recipients": []string{next}, "rights": map[string]int{next: directAll}}, 403)
	f.call("POST", "direct-shares", object{"via": id, "recipients": []string{next}}, 200)
	var child string
	check(f.s.db.QueryRow("SELECT id FROM direct_shares WHERE via=?", id).Scan(&child))
	f.cookie = other
	f.call("GET", "direct-shares/"+child+"/files", nil, 200)
	f.cookie = admin
	f.call("PUT", route, object{"rights": directView}, 200)
	f.cookie = other
	f.call("GET", "direct-shares/"+child, nil, 404)
}

func TestDirectShareAccept(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	reader, cookie := f.testReader("reader")
	_, other := f.testReader("other")
	home := f.home()
	original := f.file(filepath.Join(personalDir, home, "a.txt"))
	check(os.WriteFile(original, []byte("before"), 0600))
	id := f.shareItem(home, reader, directView|directEdit)
	route := "direct-shares/" + id
	transfer := func(action string, code int) { f.call("POST", route+"/transfer", object{"action": action}, code) }
	f.cookie = cookie
	var text struct{ Revision string }
	check(json.Unmarshal(f.call("GET", route+"/text", nil, 200).Body.Bytes(), &text))
	save := func(want int) {
		req := f.request("PUT", route+"/content", []byte("after"))
		req.Header.Set("If-Match", "\""+text.Revision+"\"")
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("save: %d %s", w.Code, w.Body.String())
		}
	}
	save(200)
	save(412)
	if f.call("GET", route+"/download", nil, 200).Body.String() != "after" {
		t.Fatal("lost shared edit")
	}
	transfer("request", 403)
	transfer("accept", 409)
	f.cookie = admin
	transfer("request", 200)
	f.cookie = other
	transfer("accept", 404)
	f.cookie = cookie
	transfer("decline", 200)
	transfer("accept", 409)
	f.cookie = admin
	transfer("request", 200)
	transfer("cancel", 200)
	f.cookie = cookie
	transfer("accept", 409)
	f.cookie = admin
	transfer("request", 200)
	run(f.s.db, "INSERT INTO user_limits(uid,bytes) VALUES(?,1)", reader)
	f.restart()
	f.cookie = cookie
	transfer("accept", 413)
	if data, err := os.ReadFile(original); err != nil || string(data) != "after" {
		t.Fatal("lost original")
	}
	run(f.s.db, "DELETE FROM user_limits WHERE uid=?", reader)
	dst := f.file(filepath.Join(personalDir, f.home()))
	check(os.WriteFile(filepath.Join(dst, "a.txt"), []byte("old"), 0600))
	transfer("accept", 200)
	for name, want := range map[string]string{"a.txt": "old", "a (1).txt": "after"} {
		if data, e := os.ReadFile(filepath.Join(dst, name)); e != nil || string(data) != want {
			t.Fatal(name, e)
		}
	}
	if _, err := os.Stat(original); !os.IsNotExist(err) {
		t.Fatal("retained original")
	}
	f.call("GET", route, nil, 404)
}

func TestShareEmail(t *testing.T) {
	f := setup(t)
	reader, cookie := f.testReader("reader")
	f.call("POST", "admin/user", object{"name": "different", "password": "reader-secret", "email": "READER@EXAMPLE.TEST"}, 409)
	f.s.syncIdentity("alice", oidcProfile{Name: "Alice", Email: "alice@example.test"}, nil)
	f.call("POST", "admin/user", object{"name": "another", "password": "reader-secret", "email": "ALICE@example.test"}, 409)
	func() {
		defer func() {
			if asFault(recover()).Code != 409 {
				t.Fatal("OIDC email collision")
			}
		}()
		f.s.syncIdentity("second", oidcProfile{Name: "Second", Email: "READER@example.test"}, nil)
	}()
	server, err := net.Listen("tcp", "127.0.0.1:0")
	check(err)
	defer server.Close()
	mail := make(chan string, 5)
	go func() {
		for {
			conn, err := server.Accept()
			if err != nil {
				return
			}
			func() {
				defer conn.Close()
				reader := textproto.NewReader(bufio.NewReader(conn))
				conn.Write([]byte("220 localhost ready\r\n"))
				for {
					line, err := reader.ReadLine()
					if err != nil {
						return
					}
					switch line {
					case "DATA":
						conn.Write([]byte("354 Send message\r\n"))
						data, e := reader.ReadDotBytes()
						if e != nil {
							return
						}
						mail <- string(data)
					case "QUIT":
						conn.Write([]byte("221 Done\r\n"))
						return
					}
					conn.Write([]byte("250 OK\r\n"))
				}
			}()
		}
	}()
	endpoint := "admin/email"
	cfg := mailSettings{Enabled: true, Site: "https://files.example.test", Sender: "Lunaris", From: "notify@example.test", Servers: []smtpServer{
		{Host: "127.0.0.1", Security: "local", Port: server.Addr().(*net.TCPAddr).Port},
		{Host: "smtp.example.test", Port: 587, Security: "starttls", Username: "sender", Password: "sensitive-value"},
	}}
	var saved struct{ Settings mailSettings }
	body := f.call("PUT", endpoint, cfg, 200).Body.Bytes()
	check(json.Unmarshal(body, &saved))
	if strings.Contains(string(body), "sensitive-value") || !saved.Settings.Servers[1].HasPassword {
		t.Fatal("secret exposed")
	}
	f.call("PUT", endpoint, cfg, 409)
	f.call("PUT", endpoint, saved.Settings, 200)
	if f.s.mailSettings(f.s.db).Servers[1].Password != "sensitive-value" {
		t.Fatal("lost secret")
	}
	saved.Settings.Revision++
	saved.Settings.Servers[1].Host = "other.example.test"
	f.call("PUT", endpoint, saved.Settings, 400)
	admin := f.cookie
	f.cookie = cookie
	f.call("GET", endpoint, nil, 403)
	f.call("PUT", endpoint, cfg, 403)
	f.cookie = admin
	check(os.WriteFile(f.file("report.txt"), []byte("confidential contents"), 0600))
	id := f.shareItem(f.vid, reader, directView)
	select {
	case msg := <-mail:
		plain, rich := emailAlternatives(t, msg)
		if !strings.Contains(msg, "To: <reader@example.test>") || !strings.Contains(rich, "Open file") {
			t.Fatal("wrong recipient or action")
		}
		for _, body := range []string{plain, rich} {
			if !strings.Contains(body, "report.txt") || strings.Contains(body, "confidential contents") || !strings.Contains(body, cfg.Site+"/shared/"+id) {
				t.Fatal("incorrect share details")
			}
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no notification")
	}
	if second := f.shareItem(f.vid, reader, directView); second != id {
		t.Fatal("reissued")
	}
	f.call("POST", endpoint+"/test", object{"id": saved.Settings.Servers[0].ID, "revision": 2, "to": "test@example.test"}, 200)
	msg := <-mail
	plain, rich := emailAlternatives(t, msg)
	if !strings.Contains(msg, "Subject: Lunaris test email") || !strings.Contains(plain, "SMTP") || !strings.Contains(rich, "SMTP") || strings.Contains(rich, "href=") {
		t.Fatal("expected a test message without a share link")
	}
}

func TestDirectShareUpgradeAndFolderTransfer(t *testing.T) {
	f := setup(t)
	owner := f.cookie
	uid, reader := f.testReader("reader")
	home := f.home()
	dir := f.file(filepath.Join(personalDir, home, "Project"))
	check(os.MkdirAll(filepath.Join(dir, "Notes"), 0700))
	check(os.WriteFile(filepath.Join(dir, "Notes", "draft.txt"), []byte("ready"), 0600))
	id := f.shareItem(home, uid, directView)
	// Simulate the preceding version's view-only table with an existing grant.
	run(f.s.db, "DROP INDEX direct_via")
	run(f.s.db, "ALTER TABLE direct_shares DROP COLUMN via")
	run(f.s.db, "ALTER TABLE direct_shares DROP COLUMN rights")
	f.restart()
	route := "direct-shares/" + id
	f.cookie = reader
	f.call("GET", route+"/files?path=Notes", nil, 200)
	f.call("POST", route+"/action", object{"op": "delete", "path": "Notes"}, 403)
	f.cookie = owner
	f.call("POST", route+"/transfer", object{"action": "request"}, 200)
	f.call("POST", route+"/transfer", object{"action": "request"}, 409)
	if _, err := os.Stat(dir); err != nil {
		t.Fatal(err)
	}
	f.cookie = reader
	f.call("POST", route+"/transfer", object{"action": "accept"}, 200)
	data, err := os.ReadFile(f.file(filepath.Join(personalDir, f.home(), "Project", "Notes", "draft.txt")))
	if err != nil || string(data) != "ready" {
		t.Fatalf("missing folder contents: %v", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("folder not moved")
	}
	f.call("GET", route, nil, 404)
}

func TestShareEmailRetryAndRevocation(t *testing.T) {
	f := setup(t)
	uid, _ := f.testReader("reader")
	if got := readProfile("sub", object{"email": "unverified@example.test", "email_verified": false}); got.Email != "" {
		t.Fatal("accepted unverified address")
	}
	// Use a closed local port so no mail can leave the fixture.
	l, err := net.Listen("tcp", "127.0.0.1:0")
	check(err)
	port := l.Addr().(*net.TCPAddr).Port
	check(l.Close())
	cfg := mailSettings{Enabled: true, From: "files@example.test", Site: "https://files.example.test", Servers: []smtpServer{{Host: "127.0.0.1", Port: port, Security: "local"}}}
	f.call("PUT", "admin/email", cfg, 200)
	check(os.WriteFile(f.file("doc.txt"), []byte("sample"), 0600))
	id := f.shareItem(f.vid, uid, directView)
	wait := func() {
		until := time.Now().Add(4 * time.Second)
		for !f.s.exists("SELECT 1 FROM share_mail WHERE share=? AND attempts=1 AND next>?", id, now()) {
			if time.Now().After(until) {
				t.Fatal("no pending retry")
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	wait()
	run(f.s.db, "UPDATE share_mail SET attempts=4")
	f.restart()
	var info struct{ Pending, Failed int }
	check(json.Unmarshal(f.call("GET", "admin/email", nil, 200).Body.Bytes(), &info))
	if info.Failed != 1 || info.Pending != 0 {
		t.Fatal(info)
	}
	f.call("POST", "admin/email/retry", object{}, 200)
	wait()
	f.call("DELETE", "direct-shares/"+id, nil, 200)
	if f.s.exists("SELECT 1 FROM share_mail") {
		t.Fatal("mail still pending after revocation")
	}
}
