package server

import (
	"io/fs"
	"mime"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
)

// Only fingerprinted Vite output is immutable. In particular the branded HTML,
// icons, API responses and user files keep their own cache policy.
var bundledAsset = regexp.MustCompile(`^/assets/[^/]+-[A-Za-z0-9_-]{8}\.(js|css|woff2)$`)

func staticUI(ui fs.FS) http.Handler {
	files := http.FileServerFS(ui)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if (r.Method != "GET" && r.Method != "HEAD") || !bundledAsset.MatchString(r.URL.Path) {
			files.ServeHTTP(w, r)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if info, err := fs.Stat(ui, name); err != nil || !info.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		h.Set("Cache-Control", "private, max-age=31536000, immutable")
		if ext := path.Ext(name); ext != ".woff2" {
			h.Add("Vary", "Accept-Encoding")
			// Keep ranges in the original file's coordinate space.
			if r.Header.Get("Range") == "" && acceptsGzip(r.Header) {
				if gz, err := fs.Stat(ui, name+".gz"); err == nil && gz.Mode().IsRegular() {
					h.Set("Content-Encoding", "gzip")
					h.Set("Content-Type", mime.TypeByExtension(ext))
					h.Set("Content-Length", strconv.FormatInt(gz.Size(), 10))
					http.ServeFileFS(w, r, ui, name+".gz")
					return
				}
			}
		}
		files.ServeHTTP(w, r)
	})
}

func acceptsGzip(h http.Header) bool {
	for _, line := range h.Values("Accept-Encoding") {
		for part := range strings.SplitSeq(line, ",") {
			coding, params, weighted := strings.Cut(part, ";")
			if !strings.EqualFold(strings.TrimSpace(coding), "gzip") {
				continue
			}
			if !weighted {
				return true
			}
			key, value, ok := strings.Cut(params, "=")
			q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
			return ok && strings.EqualFold(strings.TrimSpace(key), "q") && err == nil && q > 0 && q <= 1
		}
	}
	return false
}
