package server

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestTrustedProxies(t *testing.T) {
	t.Setenv("LUNARIS_LISTEN", "127.0.0.1:8080")
	t.Setenv("LUNARIS_PUBLIC_URL", "https://files.example.com")
	t.Setenv("LUNARIS_DATA_DIR", t.TempDir())
	t.Setenv("LUNARIS_STORAGE_BASE", "")
	t.Setenv("LUNARIS_TRUSTED_PROXIES", "192.0.2.1")
	s := &Server{Config: environment()}
	r := httptest.NewRequest("OPTIONS", "http://files.example.com/dav/", nil)
	r.Header.Set("X-Forwarded-Proto", "https")
	r.RemoteAddr = "192.0.2.1:1234"
	if !s.forwardedHTTPS(r, true) {
		t.Fatal("rejected trusted HTTPS proxy")
	}
	for _, tc := range []struct {
		values []string
		want   string
	}{
		{nil, "192.0.2.1"},
		{[]string{"198.51.100.1"}, "198.51.100.1"},
		{[]string{"2001:db8::0001"}, "2001:db8::1"},
		{[]string{"invalid"}, "192.0.2.1"},
		{[]string{"198.51.100.1, 198.51.100.2"}, "192.0.2.1"},
		{[]string{"198.51.100.1", "198.51.100.2"}, "192.0.2.1"},
	} {
		r.Header["X-Forwarded-For"] = tc.values
		if got := s.Config.passwordPeer(r); got != tc.want {
			t.Errorf("forwarded %q got %q, want %q", tc.values, got, tc.want)
		}
	}
	r.RemoteAddr = "192.0.2.2:1234"
	r.Header.Set("X-Forwarded-For", "127.0.0.1")
	if s.forwardedHTTPS(r, true) || s.Config.passwordPeer(r) != "192.0.2.2" {
		t.Fatal("trusted forwarded headers from another peer")
	}
	s.protocols.proxy = net.ParseIP("192.0.2.2")
	if !s.forwardedHTTPS(r, true) || s.forwardedHTTPS(r, false) || s.Config.passwordPeer(r) != "192.0.2.2" {
		t.Fatal("WebDAV-only trust changed")
	}
	t.Setenv("LUNARIS_LISTEN", "unix:/run/lunaris.sock")
	t.Setenv("LUNARIS_TRUSTED_PROXIES", "unix")
	s.Config = environment()
	r.RemoteAddr = "unix"
	if s.forwardedHTTPS(r, true) || s.Config.passwordPeer(r) != "" {
		t.Fatal("trusted Unix address text without a socket")
	}
	local := &net.UnixAddr{Net: "unix", Name: s.Config.Listen.Socket}
	r = r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, local))
	if got := s.Config.passwordPeer(r); got != "127.0.0.1" {
		t.Fatal(got)
	}
	s.Config.trustedProxies = proxyTrust{}
	if got := s.Config.passwordPeer(r); got != "unix" {
		t.Fatal("trusted forwarded IP by default")
	}
}

func TestTrustedProxyRanges(t *testing.T) {
	t.Setenv("LUNARIS_LISTEN", ":8080")
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	t.Setenv("LUNARIS_DATA_DIR", t.TempDir())
	t.Setenv("LUNARIS_STORAGE_BASE", "")
	t.Setenv("LUNARIS_TRUSTED_PROXIES", "192.0.2.5, 192.0.2.16/29, 198.51.100.10 - 198.51.100.20, 2001:db8::/126, 2001:db8::a-2001:db8::f, ::ffff:203.0.113.8/126")
	s := &Server{Config: environment()}
	r := httptest.NewRequest("GET", "http://files.example/api/v1/me", nil)
	r.Header.Set("X-Forwarded-Proto", "https")
	// A forwarded address inside a trusted range cannot grant trust to a peer.
	const forwarded = "192.0.2.18"
	r.Header.Set("X-Forwarded-For", forwarded)
	for _, tc := range []struct {
		ip      string
		trusted bool
	}{
		{"192.0.2.5", true}, {"192.0.2.6", false},
		{"192.0.2.15", false}, {"192.0.2.16", true}, {"192.0.2.23", true}, {"192.0.2.24", false},
		{"198.51.100.9", false}, {"198.51.100.10", true}, {"198.51.100.14", true},
		{"198.51.100.20", true}, {"198.51.100.21", false},
		{"2001:db8::3", true}, {"2001:db8::4", false}, {"2001:db8::a", true},
		{"2001:db8::f", true}, {"2001:db8::10", false},
		{"::ffff:192.0.2.17", true}, {"203.0.113.11", true}, {"203.0.113.12", false},
	} {
		r.RemoteAddr = net.JoinHostPort(tc.ip, "1234")
		if s.forwardedHTTPS(r, false) != tc.trusted || s.forwardedHTTPS(r, true) != tc.trusted {
			t.Errorf("wrong HTTPS trust for %s", tc.ip)
		}
		want := tc.ip
		if tc.trusted {
			want = forwarded
		}
		if got := s.Config.passwordPeer(r); got != want {
			t.Errorf("peer %s: password limiter got %s, want %s", tc.ip, got, want)
		}
	}
	r.RemoteAddr = "192.0.2.17:1234"
	r.Header.Add("X-Forwarded-For", "192.0.2.19")
	r.Header.Add("X-Forwarded-Proto", "https")
	if s.forwardedHTTPS(r, false) || s.Config.passwordPeer(r) != "192.0.2.17" {
		t.Fatal("accepted ambiguous forwarding headers")
	}
}

func TestInvalidTrustedProxies(t *testing.T) {
	t.Setenv("LUNARIS_DATA_DIR", t.TempDir())
	t.Setenv("LUNARIS_STORAGE_BASE", "")
	t.Setenv("LUNARIS_PUBLIC_URL", "")
	t.Setenv("LUNARIS_LISTEN", ":8080")
	reject := func(value string) {
		t.Helper()
		t.Setenv("LUNARIS_TRUSTED_PROXIES", value)
		s, err := New(fstest.MapFS{})
		if err == nil {
			s.Close()
			t.Fatalf("accepted %q", value)
		}
		if !strings.Contains(err.Error(), "LUNARIS_TRUSTED_PROXIES") {
			t.Fatalf("wrong error for %q: %v", value, err)
		}
	}
	for _, value := range []string{
		"unix", "unix,127.0.0.1", "localhost", "192.0.2.1:80", "192.0.2.1,", ",192.0.2.1",
		"192.0.2.1, ,192.0.2.2", "192.0.2.1,broken", "0.0.0.0", "::", "0.0.0.0/0", "::/0",
		"192.0.2.1/33", "2001:db8::/129", "::ffff:192.0.2.1/64", "fe80::1%en0",
		"192.0.2.2-192.0.2.1", "192.0.2.1-", "192.0.2.1-2001:db8::1",
	} {
		reject(value)
	}
	t.Setenv("LUNARIS_LISTEN", "unix:/run/lunaris.sock")
	reject("192.0.2.0/24")
	reject("unix,192.0.2.1")
}

func TestParseListen(t *testing.T) {
	for raw, want := range map[string]ListenAddress{
		"":                       {Host: "127.0.0.1", Port: "8080"},
		":8081":                  {Port: "8081"},
		"[::1]:8443":             {Host: "::1", Port: "8443"},
		"unix:/run/lunaris.sock": {Socket: "/run/lunaris.sock"},
	} {
		if got, err := ParseListen(raw); err != nil || got != want {
			t.Errorf("%q: got %+v, %v", raw, got, err)
		}
	}
	for _, raw := range []string{"localhost", ":0", ":65536", "unix:", "unix:relative.sock", "unix:@abstract", "unix:/", "unix:/run/"} {
		if _, err := ParseListen(raw); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
}

func TestUnixSocketLifecycle(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "lunaris-")
	check(err)
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "test.sock")
	addr := ListenAddress{Socket: path}
	refuse := func() {
		t.Helper()
		before, err := os.Lstat(path)
		check(err)
		if ln, err := addr.Bind(); err == nil {
			ln.Close()
			t.Fatal("overwrote an occupied path")
		}
		if after, err := os.Lstat(path); err != nil || !os.SameFile(before, after) {
			t.Fatalf("changed existing %v: %v", before.Mode(), err)
		}
	}
	check(os.WriteFile(path, []byte("keep"), 0600))
	refuse()
	check(os.Remove(path))
	check(os.Symlink("missing", path))
	refuse()
	check(os.Remove(path))

	// Leave a stale socket as an unclean exit would.
	old, err := net.ListenUnix("unix", &net.UnixAddr{Net: "unix", Name: path})
	check(err)
	refuse()
	old.SetUnlinkOnClose(false)
	check(old.Close())
	ln, err := addr.Bind()
	check(err)
	check(os.Remove(path))
	check(os.WriteFile(path, []byte("replacement"), 0600))
	check(ln.Close())
	if data, err := os.ReadFile(path); err != nil || string(data) != "replacement" {
		t.Fatalf("removed replacement on close: %q %v", data, err)
	}
}
