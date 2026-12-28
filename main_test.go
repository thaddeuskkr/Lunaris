package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"lunaris/internal/server"
)

func TestShutdownDrainsRequest(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	draining := make(chan struct{})
	h := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stop()
		// Hold this request until the server has started shutting down.
		select {
		case <-draining:
			io.WriteString(w, "finished")
		case <-r.Context().Done():
			t.Error("request interrupted")
		}
	})}
	h.RegisterOnShutdown(func() { close(draining) })
	done := make(chan error, 1)
	go func() { done <- serve(ctx, h, listener) }()
	client := http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get("http://" + listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil || string(data) != "finished" {
		t.Fatalf("response %q, %v", data, err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestHealthcheck(t *testing.T) {
	for _, status := range []int{200, 302, 503} {
		h := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/readyz" {
				t.Error("not a readiness probe")
			}
			w.WriteHeader(status)
		}))
		err := healthcheck(h.Listener.Addr().String())
		h.Close()
		if (err == nil) != (status == 200) {
			t.Fatalf("status=%d error=%v", status, err)
		}
	}
}

func TestUnixHTTP(t *testing.T) {
	// Keep the path below the Unix socket length limit.
	dir, err := os.MkdirTemp("/tmp", "lunaris-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "http.sock")
	addr := "unix:" + path
	t.Setenv("LUNARIS_LISTEN", addr)
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	t.Setenv("LUNARIS_DATA_DIR", filepath.Join(dir, "data"))
	t.Setenv("LUNARIS_STORAGE_BASE", "")
	t.Setenv("LUNARIS_WEBDAV", "1")
	t.Setenv("LUNARIS_TRUSTED_PROXIES", "unix")
	s, err := server.New(assets)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ln, err := s.Config.Listen.Bind()
	if err != nil {
		t.Fatal(err)
	}
	h := &http.Server{Handler: s}
	defer h.Close()
	go h.Serve(ln)
	if err := healthcheck(addr); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(path)
	if err != nil || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm() != 0660 {
		t.Fatalf("socket permissions: %v %v", info, err)
	}
	cl := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return new(net.Dialer).DialContext(ctx, "unix", path)
		},
	}}
	defer cl.CloseIdleConnections()
	for _, host := range []string{"files.example.com", "drive.example.net:8443"} {
		req, err := http.NewRequest("GET", "http://"+host+"/api/v1/me", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Forwarded-Proto", "https")
		res, err := cl.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var info struct{ Callback string }
		err = json.NewDecoder(res.Body).Decode(&info)
		res.Body.Close()
		if err != nil || info.Callback != "https://"+host+"/api/v1/oidc/callback" {
			t.Fatalf("Unix callback %q: %v", info.Callback, err)
		}
	}
	for _, tc := range []struct {
		proto []string
		want  int
	}{{nil, 403}, {[]string{"http"}, 403}, {[]string{"https", "http"}, 403}, {[]string{"https"}, 401}} {
		req, err := http.NewRequest("OPTIONS", "http://files.example.com/dav/", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header["X-Forwarded-Proto"] = tc.proto
		res, err := cl.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != tc.want || (res.Header.Get("WWW-Authenticate") != "") != (tc.want == 401) {
			t.Fatalf("proto %q: %d %v", tc.proto, res.StatusCode, res.Header)
		}
	}
	if err := h.Shutdown(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(path); !os.IsNotExist(err) {
		t.Fatalf("socket left after shutdown: %v", err)
	}
	if err := healthcheck(addr); err == nil {
		t.Fatal("readiness passed after shutdown")
	}
}
