package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"lunaris/internal/server"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func invoke(t *testing.T, ok bool, args ...string) string {
	t.Helper()
	var stdout, stderr bytes.Buffer
	err := run(t.Context(), args, &stdout, &stderr)
	if ok != (err == nil) {
		t.Fatalf("run %q: %v (output %q, stderr %q)", args, err, stdout.String(), stderr.String())
	}
	return stdout.String()
}

// Exercise the real HTTP API, SQLite recovery and per-device access, without
// using a browser session in the client or a live Lunaris directory.
type backend struct {
	*testing.T
	data, storage, drive string
	service              *server.Server
	endpoint             *httptest.Server
	admin                func(method, name string, payload any) []byte
}

func newBackend(t *testing.T) *backend {
	b := &backend{T: t, data: t.TempDir(), storage: t.TempDir()}
	t.Setenv("LUNARIS_DATA_DIR", b.data)
	t.Setenv("LUNARIS_STORAGE_BASE", b.storage)
	t.Setenv("LUNARIS_LISTEN", "")
	t.Setenv("LUNARIS_DAV_PROXY", "")
	t.Setenv("LUNARIS_WEBDAV", "")
	t.Setenv("LUNARIS_SFTP_LISTEN", "")
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	t.Setenv("LUNARIS_TOKEN_FILE", "")
	b.start(nil)
	t.Cleanup(func() { b.endpoint.Close(); b.service.Close() })
	var session *http.Cookie
	b.admin = func(method, name string, payload any) []byte {
		body, err := json.Marshal(payload)
		must(t, err)
		r := httptest.NewRequest(method, b.endpoint.URL+"/api/v1/"+name, bytes.NewReader(body))
		r.Header.Set("X-Lunaris", "1")
		if session != nil {
			r.AddCookie(session)
		}
		w := httptest.NewRecorder()
		b.service.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("setup %s: %d %s", name, w.Code, w.Body)
		}
		if name == "login" {
			session = w.Result().Cookies()[0]
		}
		return w.Body.Bytes()
	}
	b.admin("POST", "setup", map[string]any{"token": b.service.SetupToken(), "username": "owner", "password": "example secret", "volumes": []map[string]string{{"name": "Studio", "path": b.storage}}})
	b.admin("POST", "login", map[string]string{"name": "owner", "password": "example secret"})
	var access struct{ Password string }
	must(t, json.Unmarshal(b.admin("POST", "devices", map[string]string{"label": "lunarisctl"}), &access))
	if access.Password == "" {
		t.Fatal("token was empty")
	}
	t.Setenv("LUNARIS_TOKEN", access.Password)
	drives := invoke(t, true, "drives")
	for line := range strings.Lines(drives) {
		if strings.Contains(line, "Studio") {
			b.drive = strings.Fields(line)[0]
		}
	}
	if b.drive == "" {
		t.Fatal("missing Studio", drives)
	}
	return b
}

func (b *backend) start(intercept func(http.ResponseWriter, *http.Request) bool) {
	if b.endpoint != nil {
		b.endpoint.Close()
		b.service.Close()
	}
	app, err := server.New(fstest.MapFS{})
	must(b.T, err)
	b.service = app
	b.endpoint = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Lunaris") != "1" || !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer lun_") {
			b.Error("missing CLI headers")
		}
		if intercept != nil && intercept(w, r) {
			return
		}
		app.ServeHTTP(w, r)
	}))
	b.Setenv("LUNARIS_URL", b.endpoint.URL)
}

func TestRestartAndIndex(t *testing.T) {
	b := newBackend(t)
	src := filepath.Join(t.TempDir(), "late summer")
	must(t, os.MkdirAll(filepath.Join(src, "empty"), 0700))
	file := filepath.Join(src, "film & moon.bin")
	payload := append(bytes.Repeat([]byte("a"), 2<<20), []byte("final bytes")...)
	must(t, os.WriteFile(file, payload, 0600))
	must(t, os.WriteFile(filepath.Join(src, "zero"), nil, 0600))
	var first, second atomic.Int32
	b.start(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == "PUT" {
			if strings.HasSuffix(r.URL.Path, "/0") {
				if first.Add(1) == 1 {
					w.WriteHeader(422)
					return true
				}
			} else if second.Add(1) == 1 {
				w.WriteHeader(403)
				return true
			}
		}
		return false
	})
	args := []string{"put", "--chunks", "1", "--policy", "fail", "--to", "albums", b.drive, src}
	invoke(t, false, args...)
	if first.Load() != 2 || second.Load() != 1 {
		t.Fatal("unexpected retry counts", first.Load(), second.Load())
	}
	var restarted atomic.Int32
	b.start(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == "PUT" {
			restarted.Add(1)
			if strings.HasSuffix(r.URL.Path, "/0") {
				t.Error("re-uploaded accepted data")
			}
		}
		return false
	})
	invoke(t, true, args...)
	if restarted.Load() != 1 {
		t.Fatal("missing-only resume failed", restarted.Load())
	}
	parent := filepath.Join(b.storage, "albums", "late summer")
	got, err := os.ReadFile(filepath.Join(parent, filepath.Base(file)))
	must(t, err)
	if !bytes.Equal(got, payload) {
		t.Fatal("wrong published bytes")
	}
	if st, e := os.Stat(filepath.Join(parent, "empty")); e != nil || !st.IsDir() {
		t.Fatal("empty folder missing")
	}
	page := invoke(t, true, "ls", b.drive, "albums/late summer")
	var id string
	for line := range strings.Lines(page) {
		if strings.Contains(line, "film & moon.bin") {
			id = strings.Fields(line)[0]
		}
	}
	dst := filepath.Join(t.TempDir(), "copy")
	invoke(t, true, "get", id, dst)
	downloaded, err := os.ReadFile(dst)
	must(t, err)
	if !bytes.Equal(downloaded, payload) {
		t.Fatal("download mismatch")
	}
	deadline := time.Now().Add(12 * time.Second)
	for {
		matched := invoke(t, true, "match", b.drive, file)
		if strings.Contains(matched, id) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("file not indexed: %s", matched)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if result := invoke(t, true, "search", "--in", "albums", "--ext", "bin", "--min", "1", b.drive, "moon"); !strings.Contains(result, id) {
		t.Fatal("unexpected search", result)
	}
}

func TestSync(t *testing.T) {
	b := newBackend(t)
	src := t.TempDir()
	target := filepath.Join(b.storage, "archive")
	must(t, os.MkdirAll(filepath.Join(target, "extra"), 0700))
	must(t, os.WriteFile(filepath.Join(target, "extra", "remove"), []byte("old"), 0600))
	for _, dir := range []string{src, target} {
		must(t, os.WriteFile(filepath.Join(dir, "same"), []byte("same"), 0600))
	}
	must(t, os.WriteFile(filepath.Join(src, "publish"), []byte("new"), 0600))
	args := []string{b.drive, src, "archive"}
	sync := func(ok bool, opts ...string) string {
		return invoke(t, ok, append(append([]string{"sync"}, opts...), args...)...)
	}
	preview := sync(true, "--prune")
	if !strings.Contains(preview, "1 unchanged") || !strings.Contains(preview, "2 to remove") {
		t.Fatal(preview)
	}
	if _, err := os.Stat(filepath.Join(target, "publish")); !os.IsNotExist(err) {
		t.Fatal("dry run wrote to server")
	}
	sync(true, "--apply")
	if _, err := os.Stat(filepath.Join(target, "extra", "remove")); err != nil {
		t.Fatal("default sync pruned")
	}
	must(t, os.WriteFile(filepath.Join(src, "publish"), []byte("changed"), 0600))
	sync(false, "--apply", "--prune")
	if _, err := os.Stat(filepath.Join(target, "extra", "remove")); err != nil {
		t.Fatal("conflict pruned")
	}
	must(t, os.Symlink("../missing", filepath.Join(src, "link")))
	sync(false, "--apply", "--prune", "--replace")
	must(t, os.Remove(filepath.Join(src, "link")))
	invoke(t, false, "sync", "--apply", "--prune", b.drive, t.TempDir(), "archive")
	invoke(t, false, "sync", "--apply", "--prune", b.drive, src)
	invoke(t, false, "sync", "--apply", "--prune", b.drive, src+"/missing", "archive")
	if _, err := os.Stat(filepath.Join(target, "extra", "remove")); err != nil {
		t.Fatal("unsafe prune")
	}
	sync(true, "--apply", "--prune", "--replace")
	if _, err := os.Stat(filepath.Join(target, "extra")); !os.IsNotExist(err) {
		t.Fatal("prune failed")
	}
	data, err := os.ReadFile(filepath.Join(target, "publish"))
	must(t, err)
	if string(data) != "changed" {
		t.Fatal("failed to replace")
	}
	if next := sync(true, "--apply", "--prune"); !strings.Contains(next, "2 unchanged") {
		t.Fatal(next)
	}
}

func fixture(t *testing.T, serve http.HandlerFunc) {
	s := httptest.NewServer(serve)
	t.Cleanup(s.Close)
	t.Setenv("LUNARIS_URL", s.URL)
	t.Setenv("LUNARIS_TOKEN", "private-token")
	t.Setenv("LUNARIS_TOKEN_FILE", "")
}

func TestDownloadResume(t *testing.T) {
	for _, mode := range []string{"resume", "changed", "shorter", "malformed", "tampered", "trailing"} {
		t.Run(mode, func(t *testing.T) {
			var count atomic.Int32
			fixture(t, func(w http.ResponseWriter, r *http.Request) {
				switch count.Add(1) {
				case 1:
					w.Header().Set("ETag", `"old"`)
					w.Header().Set("Content-Length", "6")
					io.WriteString(w, "abc")
				case 2:
					w.WriteHeader(403) // stop this run with its checkpoint saved
				case 3:
					if r.Header.Get("Range") != "bytes=3-" || r.Header.Get("If-Range") != `"old"` {
						t.Error("missing range or validator")
					}
					if mode == "shorter" {
						w.WriteHeader(416)
						return
					}
					if mode == "changed" {
						w.Header().Set("ETag", `"new"`)
						io.WriteString(w, "uvwxyz")
						return
					}
					w.Header().Set("ETag", `"old"`)
					w.Header().Set("Content-Range", "bytes 3-5/6")
					if mode == "malformed" {
						w.Header().Set("Content-Range", "bytes 0-2/6")
					}
					w.WriteHeader(206)
					io.WriteString(w, "def")
				case 4:
					if mode != "shorter" || r.Header.Get("Range") != "" || r.Header.Get("If-Range") != "" {
						t.Error("expected full replacement")
					}
					w.Header().Set("ETag", `"new"`)
					io.WriteString(w, "xy")
				default:
					t.Error("unexpected request")
				}
			})
			dir := t.TempDir()
			dst := filepath.Join(dir, "film")
			invoke(t, false, "get", "f", dst)
			if mode == "trailing" {
				states, err := filepath.Glob(filepath.Join(dir, ".lunaris-get-*", "state"))
				must(t, err)
				if len(states) != 1 {
					t.Fatal("missing checkpoint")
				}
				data, err := os.ReadFile(states[0])
				must(t, err)
				must(t, os.WriteFile(states[0], append(data, '{', '}'), 0600))
			}
			if mode == "tampered" {
				parts, err := filepath.Glob(filepath.Join(dir, ".lunaris-get-*", "part"))
				must(t, err)
				if len(parts) != 1 {
					t.Fatal("missing partial")
				}
				must(t, os.WriteFile(parts[0], []byte("xyz"), 0600))
			}
			good := mode == "resume" || mode == "changed" || mode == "shorter"
			invoke(t, good, "get", "f", dst)
			data, err := os.ReadFile(dst)
			if !good {
				if !os.IsNotExist(err) {
					t.Fatal("published invalid download")
				}
				return
			}
			must(t, err)
			expected := "abcdef"
			if mode == "shorter" {
				expected = "xy"
			}
			if mode == "changed" {
				expected = "uvwxyz"
			}
			if string(data) != expected {
				t.Fatal("unexpected bytes", string(data))
			}
			invoke(t, false, "get", "f", dst)
		})
	}
}

func TestSafety(t *testing.T) {
	t.Setenv("LUNARIS_TOKEN", "token")
	t.Setenv("LUNARIS_TOKEN_FILE", "")
	for _, u := range []string{"http://example.com", "https://example.com/path", "https://me:pass@example.com", "https://example.com/?a=b", "file:///tmp/a"} {
		t.Setenv("LUNARIS_URL", u)
		if _, err := newClient(io.Discard, io.Discard); err == nil {
			t.Fatal("accepted", u)
		}
	}
	for _, name := range []string{"../mine", "/absolute", "a//b", "a/./b", "a\\b", ".Lunaris-homes", "a/.lunaris123"} {
		if remotePath(name) == nil {
			t.Fatal("accepted", name)
		}
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "credentials")
	must(t, os.WriteFile(file, []byte("private-token\n"), 0600))
	fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/me" {
			t.Error("followed redirect", r.URL.Path)
		}
		w.Header().Set("Location", "/secret")
		w.WriteHeader(302)
		fmt.Fprintln(w, `{"error":"private-token"}`)
	})
	t.Setenv("LUNARIS_TOKEN", "")
	t.Setenv("LUNARIS_TOKEN_FILE", file)
	c, err := newClient(io.Discard, io.Discard)
	must(t, err)
	if err := c.drives(t.Context()); status(err) != 302 || strings.Contains(err.Error(), "private-token") {
		t.Fatal("unredacted error or redirect")
	}
	if _, err := c.openLocal(dir); err == nil {
		t.Fatal("permitted token file upload")
	}
	must(t, os.Chmod(file, 0644))
	if _, err := newClient(io.Discard, io.Discard); err == nil {
		t.Fatal("accepted exposed credentials")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := hashReader(ctx, bytes.NewReader(nil), 1); !errors.Is(err, context.Canceled) {
		t.Fatal("ignored cancellation")
	}
}

func TestRepeatedAndRepair(t *testing.T) {
	b := newBackend(t)
	var puts, finishes atomic.Int32
	b.start(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == "PUT" {
			if strings.HasSuffix(r.URL.Path, "/1") {
				t.Error("duplicate chunk was transferred")
			}
			puts.Add(1)
		}
		if strings.HasSuffix(r.URL.Path, "/finish") && finishes.Add(1) == 1 {
			parts, err := filepath.Glob(filepath.Join(b.storage, ".lunaris-part-*"))
			if err != nil || len(parts) != 1 {
				t.Error("missing staging file", err)
				w.WriteHeader(400)
				return true
			}
			f, err := os.OpenFile(parts[0], os.O_WRONLY, 0)
			if err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return true
			}
			_, err = f.WriteAt([]byte("!"), 4<<20)
			if err != nil {
				t.Error(err)
			}
			f.Close()
		}
		return false
	})
	src := t.TempDir()
	want := append(bytes.Repeat([]byte("b"), 4<<20), []byte("tail")...)
	file := filepath.Join(src, "dup")
	must(t, os.WriteFile(file, want, 0600))
	invoke(t, true, "put", b.drive, file)
	if n, m := puts.Load(), finishes.Load(); n != 3 || m != 2 {
		t.Fatalf("expected two initial chunks and one repair, with two finishes; got %d PUT and %d finish", n, m)
	}
	actual, err := os.ReadFile(filepath.Join(b.storage, "dup"))
	must(t, err)
	if !bytes.Equal(want, actual) {
		t.Fatal("corrupted transfer published")
	}
	if out := invoke(t, true, "put", b.drive, file); !strings.Contains(out, "Skipped") || puts.Load() != 3 {
		t.Fatal("identical upload not skipped", out)
	}
}

func TestRejectPartialAPIResponse(t *testing.T) {
	for _, code := range []int{200, 206} {
		fixture(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(code)
			io.WriteString(w, `{"user":{"ID":"me"},"volumes":[]}`)
			if code == 200 {
				io.WriteString(w, strings.Repeat(" ", 16<<20))
			}
		})
		invoke(t, false, "drives")
	}
}

func TestInvalidChunkConfirmation(t *testing.T) {
	file := filepath.Join(t.TempDir(), "note.txt")
	must(t, os.WriteFile(file, []byte("abc"), 0600))
	for _, code := range []int{200, 206} {
		fixture(t, func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.Method == "PUT":
				w.WriteHeader(code)
				io.WriteString(w, "true")
				if code == 200 {
					io.WriteString(w, strings.Repeat(" ", 60)+"false")
				}
			case strings.HasSuffix(r.URL.Path, "/finish"):
				t.Error("finished without confirmation")
			default:
				io.WriteString(w, `{"id":"one","state":"active","missing":[0]}`)
			}
		})
		invoke(t, false, "put", "drive", file)
	}
}

func TestIncompleteListingNeverPrunes(t *testing.T) {
	source := t.TempDir()
	must(t, os.WriteFile(filepath.Join(source, "source"), []byte("ok"), 0600))
	for _, remote := range []string{
		`{"items":[{"ID":"id","Path":"dir/extra","Version":"v"}],"total":2}`,
		`{"items":[{"ID":"id","Path":"out/extra","Version":"v"}],"total":1}`,
		`{"items":[{"ID":"id","Path":"dir/../extra","Version":"v"}],"total":1}`,
		`{"items":[{"ID":"id","Path":"dir/extra"}],"total":1}`,
	} {
		fixture(t, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != "GET" {
				t.Error("mutated despite unsafe listing")
			}
			io.WriteString(w, remote)
		})
		invoke(t, false, "sync", "--apply", "--prune", "drive", source, "dir")
	}
}

func TestSyncPermissionsAndHistory(t *testing.T) {
	b := newBackend(t)
	full := os.Getenv("LUNARIS_TOKEN")
	var d struct{ ID, Password string }
	must(t, json.Unmarshal(b.admin("POST", "devices", map[string]any{"label": "Reader", "volume": b.drive, "readonly": true}), &d))
	b.admin("PUT", "rules?volume="+b.drive, map[string]any{"Retention": 2, "Organize": "day"})
	// A browser transfer may have been routed to a date folder. An
	// otherwise identical CLI transfer must preserve the requested path.
	pending, e := hashReader(t.Context(), strings.NewReader("date"), 4)
	must(t, e)
	pending.Volume, pending.Path, pending.Policy = b.drive, "pending.txt", "fail"
	var upload struct{ ID string }
	must(t, json.Unmarshal(b.admin("POST", "uploads", pending), &upload))
	file := filepath.Join(t.TempDir(), "pending.txt")
	must(t, os.WriteFile(file, []byte("date"), 0600))
	invoke(t, false, "put", "--policy", "fail", b.drive, file)
	b.admin("DELETE", "uploads/"+upload.ID+"?cancel", nil)
	src := t.TempDir()
	remote := filepath.Join(b.storage, "files")
	must(t, os.Mkdir(remote, 0700))
	must(t, os.WriteFile(filepath.Join(remote, "keep.txt"), []byte("old"), 0600))
	must(t, os.WriteFile(filepath.Join(remote, "remove.txt"), []byte("extra"), 0600))
	must(t, os.WriteFile(filepath.Join(src, "keep.txt"), []byte("new"), 0600))
	t.Setenv("LUNARIS_TOKEN", d.Password)
	if out := invoke(t, true, "drives"); strings.Count(out, "\n") != 1 || !strings.Contains(out, "\tlr\t") {
		t.Fatal("unexpected read-only scope", out)
	}
	invoke(t, true, "sync", "--prune", "--replace", b.drive, src, "files")
	invoke(t, false, "sync", "--apply", "--prune", "--replace", b.drive, src, "files")
	invoke(t, false, "put", b.drive, filepath.Join(src, "keep.txt"))
	got, e := os.ReadFile(filepath.Join(remote, "keep.txt"))
	must(t, e)
	if string(got) != "old" {
		t.Fatal("read-only token wrote")
	}
	if _, e := os.Stat(filepath.Join(remote, "remove.txt")); e != nil {
		t.Fatal("read-only token pruned")
	}
	t.Setenv("LUNARIS_TOKEN", full)
	invoke(t, true, "sync", "--apply", "--prune", "--replace", b.drive, src, "files")
	got, e = os.ReadFile(filepath.Join(remote, "keep.txt"))
	must(t, e)
	if string(got) != "new" {
		t.Fatal("sync unexpectedly routed uploads by date")
	}
	retained, e := filepath.Glob(filepath.Join(b.storage, ".lunaris-history-*"))
	must(t, e)
	if len(retained) != 2 {
		t.Fatal("expected retained version and trash after prune", retained)
	}
	if _, e := os.Stat(filepath.Join(remote, "remove.txt")); !os.IsNotExist(e) {
		t.Fatal("prune failed")
	}
}

func TestUploadRetryPolicy(t *testing.T) {
	b := newBackend(t)
	file := filepath.Join(t.TempDir(), "data.txt")
	must(t, os.WriteFile(file, []byte("a small test"), 0600))
	setLimit := func(limit int) {
		var view struct{ Settings map[string]any }
		must(t, json.Unmarshal(b.admin("GET", "admin/settings", nil), &view))
		view.Settings["UploadRetries"] = limit
		b.admin("PUT", "admin/settings", view.Settings)
	}
	setLimit(0)
	var puts, starts, finishes atomic.Int32
	var startKey atomic.Value
	b.start(func(w http.ResponseWriter, r *http.Request) bool {
		switch {
		case r.Method == "PUT":
			if puts.Add(1) <= 2 {
				w.WriteHeader(422)
				return true
			}
		case strings.HasSuffix(r.URL.Path, "/finish"):
			if finishes.Add(1) == 1 {
				b.service.ServeHTTP(httptest.NewRecorder(), r)
				w.WriteHeader(503)
				return true
			}
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/uploads"):
			key := r.Header.Get("X-Lunaris-Start")
			if len(key) != 48 {
				t.Error("missing start key")
			}
			switch starts.Add(1) {
			case 2:
				startKey.Store(key)
				b.service.ServeHTTP(httptest.NewRecorder(), r)
				w.WriteHeader(502)
				return true
			case 3:
				if key != startKey.Load() {
					t.Error("changed retry identity")
				}
			}
		}
		return false
	})
	invoke(t, false, "put", b.drive, file)
	if puts.Load() != 1 {
		t.Fatal("retried with zero limit")
	}
	setLimit(2)
	invoke(t, true, "put", b.drive, file)
	if puts.Load() != 3 || starts.Load() != 3 || finishes.Load() != 2 {
		t.Fatal("unexpected retry counts", puts.Load(), starts.Load(), finishes.Load())
	}
	got, err := os.ReadFile(filepath.Join(b.storage, "data.txt"))
	must(t, err)
	if string(got) != "a small test" {
		t.Fatal("unexpected published content")
	}
}

func TestUploadRepairBound(t *testing.T) {
	file := filepath.Join(t.TempDir(), "limit.txt")
	must(t, os.WriteFile(file, []byte("original"), 0600))
	var puts, finishes atomic.Int32
	fixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/v1/me":
			io.WriteString(w, `{"uploadRetries":1}`)
		case r.Method == "PUT":
			if puts.Add(1) == 1 {
				w.WriteHeader(422)
				return
			}
			io.WriteString(w, "true")
		default:
			if strings.HasSuffix(r.URL.Path, "/finish") {
				finishes.Add(1)
			}
			io.WriteString(w, `{"state":"active","id":"id","missing":[0]}`)
		}
	})
	invoke(t, false, "put", "drive", file)
	if puts.Load() != 2 || finishes.Load() != 1 {
		t.Fatal("verification reset chunk attempts", puts.Load(), finishes.Load())
	}
}
