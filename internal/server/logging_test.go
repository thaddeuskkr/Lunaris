package server

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"
)

// Reopen the isolated fixture with an instance-local sink. Stop the workers
// before inspecting the buffer so the tests also exercise concurrent logging.
func captureLogs(f *fixture, level string) func() string {
	f.Helper()
	f.s.Close()
	f.s = nil
	f.Setenv("LUNARIS_LOG_LEVEL", level)
	var out bytes.Buffer
	s, err := openServer(fstest.MapFS{}, false, &out)
	if err != nil {
		f.Fatal(err)
	}
	f.s = s
	return func() string {
		s.Close()
		f.s = nil
		return out.String()
	}
}

func checkLogs(t *testing.T, output string, want, absent []string) {
	t.Helper()
	for _, value := range want {
		if !strings.Contains(output, value) {
			t.Errorf("missing %q in logs:\n%s", value, output)
		}
	}
	for _, value := range absent {
		if strings.Contains(output, value) {
			t.Errorf("unexpected %q in logs", value)
		}
	}
}

func TestServerActivityLogs(t *testing.T) {
	f := setup(t)
	output := captureLogs(f, "")
	f.call("GET", "me", nil, 200)
	f.call("GET", "jobs", nil, 200)
	f.s.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/readyz", nil))
	f.call("POST", "login", object{"name": "admin", "password": "wrong-secret"}, 401)
	f.call("POST", "login", object{"name": "admin", "password": "a long test secret"}, 200)
	f.call("GET", "files?volume="+f.vid, nil, 200)
	const name = "confidential-file.txt"
	body := []byte("private body")
	m := f.upload(name, body)
	id := f.post("uploads", m)
	p := "uploads/" + id
	f.call("POST", p+"/finish", nil, 200) // incomplete, no publication
	f.call("POST", "uploads?resume="+id, m, 200)
	f.call("PUT", p+"/0", []byte("invalid"), 422)
	f.call("PUT", p+"/0", body, 200)
	f.call("POST", p+"/finish", nil, 200)
	f.call("POST", p+"/finish", nil, 200) // replay
	job := f.post("jobs", taskRequest{Operation: f.reviewed(f.op("delete", name))})
	f.taskState(job, "done")

	logs := output()
	checkLogs(t, logs, []string{
		"Server initialized", "setup_required=false", "shared_roots=1",
		`level=WARN msg="Failed sign-in"`, "status=401", `action="Sign in"`, "File listing",
		"Upload started", "Upload resumed", "upload=" + id[:12] + " chunk=0 received_bytes=7", "status=422", "Corrupt chunk",
		"Upload completed", "bytes=12", "reused_bytes=0", "job=" + job[:12],
		"kind=delete state=running", "kind=delete state=done", "action=delete", "duration=",
	}, []string{
		"DEBUG", "route=/api/v1/me", "route=/api/v1/jobs", "readyz", id, job,
		name, f.cookie, f.dir, "wrong-secret", "a long test secret", "private body",
	})
	if strings.Count(logs, "Upload completed") != 1 || strings.Count(logs, "method=PUT") != 1 {
		t.Fatal("successful chunks or repeated finish calls produced extra activity")
	}
}

func TestDebugLogRedactionAndStreaming(t *testing.T) {
	f := setup(t)
	output := captureLogs(f, "DEBUG")
	const file = "sensitive-name.txt"
	fid := strings.TrimPrefix(mediaFile(f, file, []byte("sensitive payload")), "files/")
	_, link := f.shareLink(fid, "")
	r := f.request("GET", link+"/download/"+file+"?q=secret-query", nil)
	r.Header.Set("Range", "bytes=1-4")
	r.Header.Set("X-Lunaris-Resume", "hidden-resume-key")
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, r)
	if w.Code != 206 || w.Body.String() != "ensi" {
		t.Fatal("range response changed")
	}
	f.call("GET", "me", nil, 200)
	f.call("GET", "oidc/callback?code=private-code&state=private-state", nil, 404)
	f.call("GET", "nonexistent/private-path", nil, 404)
	r = f.request("GET", "files?path=private-path", nil)
	r.Header.Set("Authorization", "Bearer secret-authorization")
	f.s.ServeHTTP(httptest.NewRecorder(), r)
	f.s.mux.HandleFunc("GET /test-error", func(http.ResponseWriter, *http.Request) {
		check(&os.PathError{Op: "read", Path: "private-path", Err: errors.New("private-error")})
	})
	f.s.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", f.origin+"/test-error", nil))
	f.s.mux.HandleFunc("GET /test-cancel", func(http.ResponseWriter, *http.Request) {
		check(context.Canceled)
	})
	f.s.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", f.origin+"/test-cancel", nil))
	f.s.mux.HandleFunc("GET /test-abort", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(206)
		_, _ = io.WriteString(w, "part")
		check(http.NewResponseController(w).Flush())
		panic(http.ErrAbortHandler)
	})
	w = httptest.NewRecorder()
	func() {
		defer func() {
			if recover() != http.ErrAbortHandler {
				t.Error("stream abort must propagate to net/http")
			}
		}()
		f.s.ServeHTTP(w, httptest.NewRequest("GET", f.origin+"/test-abort", nil))
	}()
	if !w.Flushed || w.Body.String() != "part" {
		t.Fatal("partial stream changed")
	}
	logs := output()
	checkLogs(t, logs, []string{
		"level=DEBUG", "route=/api/v1/me status=200", "route=/api/v1/oidc/callback",
		"route=/api/v1/public/{token}/download/{file...} status=206 bytes=4", "duration=",
		`level=ERROR msg="HTTP request failed" method=GET route=/test-error status=500`,
		"source=logging_test.go:",
		`level=DEBUG msg="HTTP request cancelled"`, "route=/test-abort status=206 bytes=4",
	}, []string{file, fid, link[7:], f.cookie, f.dir, "sensitive payload", "secret-query",
		"hidden-resume-key", "private-code", "private-state", "private-path", "private-error", "secret-authorization"})
}

func TestServerLogLevels(t *testing.T) {
	for _, level := range []string{"warn", "error"} {
		var out bytes.Buffer
		logger := serverLogger(&out, level)
		logger.Debug("detail")
		logger.Info("activity")
		logger.Warn("warning")
		logger.Error("failure")
		logs := out.String()
		if strings.Contains(logs, "detail") || strings.Contains(logs, "activity") ||
			strings.Contains(logs, "warning") != (level == "warn") || !strings.Contains(logs, "failure") {
			t.Errorf("wrong filter at %s: %s", level, logs)
		}
	}
	t.Setenv("LUNARIS_LOG_LEVEL", "invalid")
	t.Setenv("LUNARIS_DATA_DIR", t.TempDir())
	if _, err := New(fstest.MapFS{}); err == nil || !strings.Contains(err.Error(), "LUNARIS_LOG_LEVEL") {
		t.Fatal("expected invalid log level to fail startup")
	}
}
