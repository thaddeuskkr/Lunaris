package server

import (
	"bytes"
	"encoding/base64"
	"html"
	"image"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"strings"
	"sync/atomic"
	"testing"
)

// Read the wire message the way a recipient would, including soft line breaks.
func emailAlternatives(t *testing.T, raw string) (string, string) {
	t.Helper()
	msg, err := mail.ReadMessage(strings.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	typ, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil || typ != "multipart/alternative" || params["boundary"] == "" {
		t.Fatalf("invalid multipart header %q: %v", typ, err)
	}
	parts := multipart.NewReader(msg.Body, params["boundary"])
	read := func(want string) string {
		t.Helper()
		part, err := parts.NextPart()
		if err != nil {
			t.Fatal(err)
		}
		typ, params, err := mime.ParseMediaType(part.Header.Get("Content-Type"))
		if err != nil || typ != want || params["charset"] != "utf-8" {
			t.Fatalf("expected %s in UTF-8, got %v", want, part.Header)
		}
		data, err := io.ReadAll(part)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	plain, rich := read("text/plain"), read("text/html")
	if _, err := parts.NextPart(); err != io.EOF {
		t.Fatalf("expected only two alternatives: %v", err)
	}
	return plain, rich
}

func TestEmailContent(t *testing.T) {
	cfg := mailSettings{From: "sender@example.test", Site: "https://files.example.test"}
	a := defaults().Appearance
	a.AppName = "Studio & Co"
	a.Accent, a.DarkAccent = "#fbc442", "#232780"
	a.Icon = "/api/v1/icon?v=1"
	const name = "Résumé <img src=x> & notes"
	const sender = "Zoë <script>alert(1)"
	for _, tt := range []struct {
		action, kind, title, suffix string
		folder                      bool
		total                       int
	}{
		{"Open file", "share", name, "/abc", false, 1},
		{"Open folder", "share", name, "/abc", true, 1},
		{"View shared files", "share", "3 files", "", false, 3},
		{"Review request", "transfer", name, "", true, 1},
	} {
		t.Run(tt.action, func(t *testing.T) {
			share := shareNotification{from: sender, path: "private-parent/" + name, id: "abc", kind: tt.kind, folder: tt.folder, total: tt.total}
			raw := cfg.message("recipient@example.test", a, share.content(cfg.Site))
			plain, rich := emailAlternatives(t, string(raw))
			link := cfg.Site + "/shared" + tt.suffix
			for _, value := range []string{a.AppName, sender, tt.title, tt.action, link} {
				if !strings.Contains(plain, value) || !strings.Contains(rich, html.EscapeString(value)) {
					t.Errorf("missing %q from message", value)
				}
			}
			if !strings.HasSuffix(plain, link) || strings.Count(rich, `href="`+link+`"`) != 2 {
				t.Error("wrong action or fallback link")
			}
			if strings.Contains(plain+rich, "private-parent") || tt.total > 1 && strings.Contains(plain+rich, "Résumé") {
				t.Error("unexpected file details")
			}
			for _, bad := range []string{"<script", "<img", "ZgotmplZ", a.Icon, `class="orbit"`} {
				if strings.Contains(rich, bad) {
					t.Errorf("unexpected %q in HTML", bad)
				}
			}
			if !strings.Contains(rich, a.Accent) || !strings.Contains(rich, a.DarkAccent) {
				t.Error("missing configured colours")
			}
		})
	}
}

func TestEmailPhoto(t *testing.T) {
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.URL.Path {
		case "/photo":
			w.Write(cameraSample(false))
		case "/redirect":
			http.Redirect(w, r, "/photo", http.StatusFound)
		case "/oversize":
			w.Write(make([]byte, (2<<20)+1))
		default:
			w.Write([]byte("not an image"))
		}
	}))
	defer provider.Close()
	var photo mailPhoto
	issuer := provider.URL + "/tenant"
	src := provider.URL + "/photo?profile=private"
	if data, fetched := photo.load("https://different.example", src); fetched || data != nil || calls.Load() != 0 {
		t.Fatal("contacted a third-party picture host")
	}
	data, fetched := photo.load(issuer, src)
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if !fetched || err != nil || format != "jpeg" || cfg.Width != 80 || cfg.Height != 80 || bytes.Contains(data, []byte("Exif")) {
		t.Fatal("expected a cropped thumbnail without source metadata")
	}
	if next, fetched := photo.load(issuer, src); fetched || !bytes.Equal(data, next) || calls.Load() != 1 {
		t.Fatal("did not reuse the picture for the next recipient")
	}
	if next, _ := photo.load("", src); next != nil {
		t.Fatal("kept using a picture after removing the issuer")
	}
	for _, path := range []string{"/redirect", "/invalid", "/oversize"} {
		if next, _ := photo.load(issuer, provider.URL+path); next != nil {
			t.Fatalf("unexpected image for %s", path)
		}
	}
	if calls.Load() != 4 {
		t.Fatal("followed a redirect")
	}

	settings := mailSettings{From: "sender@example.test", Site: "https://files.example.test"}
	content := shareNotification{from: "Éva", path: "report.pdf", id: "id", total: 1}.content(settings.Site)
	content.photo = data
	raw := settings.message("reader@example.test", defaults().Appearance, content)
	message, err := mail.ReadMessage(bytes.NewReader(raw))
	check(err)
	_, outer, err := mime.ParseMediaType(message.Header.Get("Content-Type"))
	check(err)
	parts := multipart.NewReader(message.Body, outer["boundary"])
	text, err := parts.NextPart()
	check(err)
	plain, err := io.ReadAll(text)
	check(err)
	body, err := parts.NextPart()
	check(err)
	typ, params, err := mime.ParseMediaType(body.Header.Get("Content-Type"))
	check(err)
	if typ != "multipart/related" || params["type"] != "text/html" || bytes.Contains(plain, []byte("cid:")) || bytes.Contains(raw, []byte(provider.URL)) {
		t.Fatal("unexpected MIME layout or picture URL")
	}
	related := multipart.NewReader(body, params["boundary"])
	page, err := related.NextPart()
	check(err)
	rich, err := io.ReadAll(page)
	check(err)
	pic, err := related.NextPart()
	check(err)
	cid := strings.Trim(pic.Header.Get("Content-ID"), "<>")
	if cid == "" || !bytes.Contains(rich, []byte(`src="cid:`+cid+`" alt="É"`)) ||
		pic.Header.Get("Content-Type") != "image/jpeg" || pic.Header.Get("Content-Disposition") != "inline" {
		t.Fatal("missing inline picture reference")
	}
	decoded, err := io.ReadAll(base64.NewDecoder(base64.StdEncoding, pic))
	if err != nil || !bytes.Equal(decoded, data) {
		t.Fatal("corrupted inline image")
	}
}
