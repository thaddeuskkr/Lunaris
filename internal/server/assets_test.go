package server

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
)

func TestStaticUI(t *testing.T) {
	const script = "assets/app-aB_123-4.js"
	handler := staticUI(fstest.MapFS{
		script:                       {Data: []byte("original")},
		script + ".gz":               {Data: []byte("gzipped")},
		"assets/font-abcd1234.woff2": {Data: []byte("font")},
		"assets/app-abcd1234.css":    {Data: []byte("style")},
		"assets/plain.js":            {Data: []byte("plain")},
		"icon.svg":                   {Data: []byte("icon")},
	})
	get := func(method, name, encoding, requested string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/"+name, nil)
		r.Header.Set("Accept-Encoding", encoding)
		if requested != "" {
			r.Header.Set("Range", requested)
		}
		w := httptest.NewRecorder()
		w.Header().Set("Cache-Control", "private, no-store")
		handler.ServeHTTP(w, r)
		return w
	}
	for _, tc := range []struct {
		encoding string
		gzip     bool
	}{
		{"", false}, {"br, gzip", true}, {"gzip;q=0", false}, {"br, GZip; q=0.4", true},
		{"gzip;q=0.000, *", false}, {"gzip;q=invalid", false}, {"xgzip", false},
	} {
		for _, method := range []string{"GET", "HEAD"} {
			w := get(method, script, tc.encoding, "")
			h := w.Header()
			encoding, want := "", "original"
			if tc.gzip {
				encoding, want = "gzip", "gzipped"
			}
			if w.Code != http.StatusOK || h.Get("Content-Encoding") != encoding ||
				h.Get("Vary") != "Accept-Encoding" || !strings.Contains(h.Get("Cache-Control"), "immutable") ||
				!strings.Contains(h.Get("Content-Type"), "javascript") || h.Get("Content-Length") != strconv.Itoa(len(want)) {
				t.Errorf("%s %q: %d %v", method, tc.encoding, w.Code, h)
			}
			if method == "HEAD" {
				want = ""
			}
			if w.Body.String() != want {
				t.Errorf("%s %q: body %q", method, tc.encoding, w.Body.String())
			}
		}
	}
	w := get("GET", script, "gzip", "bytes=2-5")
	if w.Code != http.StatusPartialContent || w.Body.String() != "igin" || w.Header().Get("Content-Encoding") != "" {
		t.Fatalf("range: %d %q %v", w.Code, w.Body.String(), w.Header())
	}
	for _, name := range []string{"assets/font-abcd1234.woff2", "assets/app-abcd1234.css"} {
		w := get("GET", name, "gzip", "")
		if w.Code != 200 || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") || w.Header().Get("Content-Encoding") != "" {
			t.Fatalf("identity fallback %s: %d %v", name, w.Code, w.Header())
		}
	}
	for _, name := range []string{"assets/missing-abcd1234.js", "assets/plain.js", "icon.svg"} {
		if h := get("GET", name, "gzip", "").Header(); strings.Contains(h.Get("Cache-Control"), "immutable") {
			t.Fatalf("%s cached: %v", name, h)
		}
	}
}
