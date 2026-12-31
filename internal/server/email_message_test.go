package server

import (
	"html"
	"io"
	"mime"
	"mime/multipart"
	"net/mail"
	"strings"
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
