package server

import (
	"bytes"
	"cmp"
	"html"
	"image/png"
	"io"
	"io/fs"
	"net/http"
	"regexp"
	"strings"
	"unicode"
)

// Only publish re-encoded pixels, never the original upload or its metadata.
func readIcon(w http.ResponseWriter, r *http.Request) []byte {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2<<20))
	require(err == nil, 413, "Maximum icon size is 2 MiB")
	size, err := png.DecodeConfig(bytes.NewReader(data))
	require(err == nil && size.Width <= 512 && size.Height <= 512, 400, "Use a PNG up to 512 × 512 pixels")
	img, err := png.Decode(bytes.NewReader(data))
	require(err == nil, 400, "Invalid PNG")
	var clean bytes.Buffer
	check(png.Encode(&clean, img))
	return clean.Bytes()
}

// Use one safe download suggestion for browser save dialogs and HTTP responses.
func (a Appearance) archiveName() string {
	name := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) || r == ' ' || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, cmp.Or(a.AppName, "Lunaris"))
	return name + ".zip"
}

// A public page has no file location. Never expose template tokens in the initial title.
var locationToken = regexp.MustCompile(`\{(folder|volume|path)\}`)

func publicTitle(template, name string) string {
	if template == "" || locationToken.MatchString(template) {
		return name
	}
	return strings.ReplaceAll(template, "{app}", name)
}

// Match the browser canvas and the first styled frame to the signed-in theme
// before the bundle loads. The profile takes over once React is ready.
func serveApp(w http.ResponseWriter, ui fs.FS, a Appearance, theme string) {
	page, err := fs.ReadFile(ui, "index.html")
	check(err)
	scheme := theme
	if theme != "light" && theme != "dark" {
		theme, scheme = "system", "light dark"
	}
	name := cmp.Or(a.AppName, "Lunaris")
	// A single upload covers both themes, including existing installations.
	icon := cmp.Or(a.Icon, a.DarkIcon, "/moon.svg")
	darkIcon := cmp.Or(a.DarkIcon, a.Icon, "/moon-dark.svg")
	if theme == "dark" {
		icon = darkIcon
	}
	// Let the browser resolve System before the client can read matchMedia.
	link := func(rel, src, dark string) string {
		tag := `<link rel="` + rel + `" href="` + html.EscapeString(src) + `"`
		if theme == "system" && src != dark {
			tag += ` media="(prefers-color-scheme: light)" /><link rel="` + rel + `" href="` +
				html.EscapeString(dark) + `" media="(prefers-color-scheme: dark)"`
		}
		return tag
	}
	replace := strings.NewReplacer(
		`data-theme="system"`, `data-theme="`+theme+`"`,
		`name="color-scheme" content="light dark"`, `name="color-scheme" content="`+scheme+`"`,
		"<title>Lunaris</title>", "<title>"+html.EscapeString(publicTitle(a.TabTitle, name))+"</title>",
		`content="Lunaris"`, `content="`+html.EscapeString(name)+`"`,
		`<link rel="icon" href="/moon.svg"`, link("icon", cmp.Or(a.Favicon, icon), cmp.Or(a.Favicon, darkIcon)),
		`<link rel="apple-touch-icon" href="/moon.svg"`, link("apple-touch-icon", icon, darkIcon),
	)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = replace.WriteString(w, string(page))
}
