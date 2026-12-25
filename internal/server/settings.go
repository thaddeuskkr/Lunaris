package server

import (
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

type Identity struct {
	Name           string
	Issuer, Client string
	Secret         string `json:",omitempty"`
	Only, Redirect bool
	Admin, Allowed []string
	Claim          string
	Scopes         []string
}
type Appearance struct {
	ShowUploadProgress                           bool
	AppName, TabTitle, LoginTitle, LoginSubtitle string
	Icon, Favicon, ProviderIcon                  string
	Style
	Wallpaper string
}

type Style struct {
	Base, Accent, Font, HeadingFont, Background string
	Blur, Opacity                               int
}

// Published snapshots are immutable. The client receives a copy without credentials.
type Settings struct {
	Revision            int64
	SessionHours        int
	DefaultStorageLimit int64
	Deduplicate         bool
	OIDC                Identity
	Appearance          Appearance
}

func defaults() Settings {
	return Settings{SessionHours: 168, OIDC: Identity{Claim: "groups", Scopes: []string{"openid", "profile", "email", "groups"}},
		Appearance: Appearance{ShowUploadProgress: true, Style: Style{Base: "#eef2ff", Accent: "#5955db", Font: "DM Sans", HeadingFont: "Fraunces", Blur: 26, Opacity: 82}}}
}
func canonical(p string) string {
	abs, e := filepath.Abs(p)
	check(e)
	real, e := filepath.EvalSymlinks(abs)
	check(e)
	return real
}
func environment() Config {
	c := Config{Listen: os.Getenv("LUNARIS_LISTEN"), Data: os.Getenv("LUNARIS_DATA_DIR"), URL: strings.TrimRight(os.Getenv("LUNARIS_PUBLIC_URL"), "/"), StorageBase: os.Getenv("LUNARIS_STORAGE_BASE")}
	if c.Listen == "" {
		c.Listen = "127.0.0.1:8080"
	}
	host, port, e := net.SplitHostPort(c.Listen)
	check(e)
	n, e := strconv.Atoi(port)
	require(e == nil && n >= 1 && n <= 65535, 400, "Invalid LUNARIS_LISTEN port")
	if c.URL == "" {
		if host == "" || net.ParseIP(host).IsUnspecified() {
			host = "127.0.0.1"
		}
		c.URL = "http://" + net.JoinHostPort(host, port)
	}
	u, e := url.Parse(c.URL)
	require(e == nil && u.Hostname() != "" && (u.Scheme == "https" || u.Scheme == "http") && u.User == nil && u.Path == "" && u.RawQuery == "" && u.Fragment == "" && !u.ForceQuery, 400, "LUNARIS_PUBLIC_URL must be an HTTP(S) origin")
	if c.Data == "" {
		c.Data = "./data"
	}
	check(os.MkdirAll(c.Data, 0700))
	c.Data = canonical(c.Data)
	if c.StorageBase != "" {
		c.StorageBase = canonical(c.StorageBase)
	}
	return c
}
func (s *Server) SetupToken() string {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	return s.setupToken
}
func (s *Server) hasLocalAdmin() bool {
	return len(s.rows("SELECT 1 FROM users WHERE subject IS NULL AND disabled=0 AND admin=1 LIMIT 1")) > 0
}
func (s *Server) loadSettings() {
	c := defaults()
	var raw string
	e := s.db.QueryRow("SELECT value FROM settings WHERE key='runtime'").Scan(&raw)
	if e == sql.ErrNoRows {
		s.setupToken = token()
	} else {
		check(e)
		check(json.Unmarshal([]byte(raw), &c))
		require(c.Revision > 0, 500, "Invalid stored settings")
	}
	s.settings.Store(&c)
	s.loadRoots()
}
func persist(t *sql.Tx, c Settings) {
	b, e := json.Marshal(c)
	check(e)
	if c.Revision == 1 {
		run(t, "INSERT INTO settings VALUES('runtime',?)", string(b))
	} else {
		run(t, "UPDATE settings SET value=? WHERE key='runtime'", string(b))
	}
}
func (s *Server) settingsView() object {
	c := *s.settings.Load()
	hasSecret := c.OIDC.Secret != ""
	c.OIDC.Secret = ""
	return object{"settings": c, "hasSecret": hasSecret, "callback": s.Config.URL + "/api/v1/oidc/callback", "storageBase": s.Config.StorageBase, "personalBase": s.personalBase()}
}

var color = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)
var gradient = regexp.MustCompile(`^(linear|radial|conic)-gradient\([a-zA-Z0-9#.,% +\-()]+\)$`)

func displayText(value string, limit int) string {
	value = strings.TrimSpace(value)
	require(utf8.RuneCountInString(value) <= limit && strings.IndexFunc(value, unicode.IsControl) < 0, 400, fmt.Sprintf("Use a single line of up to %d characters", limit))
	return value
}
func validateStyle(a *Style) {
	require(color.MatchString(a.Base) && color.MatchString(a.Accent), 400, "Use six-digit hex colours")
	require(a.Opacity >= 80 && a.Opacity <= 100 && a.Blur >= 0 && a.Blur <= 80, 400, "Invalid opacity or blur")
	a.Font = strings.TrimSpace(a.Font)
	a.HeadingFont = strings.TrimSpace(a.HeadingFont)
	for _, font := range []string{a.Font, a.HeadingFont} {
		require(len(font) > 0 && len(font) <= 128 && !strings.ContainsAny(font, "();{}") && strings.IndexFunc(font, unicode.IsControl) < 0, 400, "Invalid font family")
	}
	require(a.Background == "" || color.MatchString(a.Background) || len(a.Background) <= 512 && gradient.MatchString(a.Background) && !strings.Contains(strings.ToLower(a.Background), "url"), 400, "Use a hex colour or CSS gradient")
}
func validate(c *Settings) {
	require(c.SessionHours >= 1 && c.SessionHours <= 8760, 400, "Session lifetime must be 1–8760 hours")
	validateLimit(c.DefaultStorageLimit)
	a := &c.Appearance
	a.AppName = displayText(a.AppName, 48)
	a.TabTitle = displayText(a.TabTitle, 80)
	a.LoginTitle = displayText(a.LoginTitle, 80)
	a.LoginSubtitle = displayText(a.LoginSubtitle, 160)
	c.OIDC.Name = displayText(c.OIDC.Name, 48)
	validateStyle(&a.Style)
	o := &c.OIDC
	o.Issuer = strings.TrimSpace(o.Issuer)
	if o.Issuer == "" {
		require(!o.Only && !o.Redirect, 400, "Enable an identity provider first")
		*o = defaults().OIDC
		return
	}
	u, e := url.Parse(o.Issuer)
	require(e == nil && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" && (u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback())), 400, "Use an HTTPS issuer URL")
	require(strings.TrimSpace(o.Client) != "" && strings.TrimSpace(o.Claim) != "" && slices.Contains(o.Scopes, "openid"), 400, "Provide a client ID, group claim and openid scope")
	if o.Only {
		require(slices.ContainsFunc(o.Admin, func(g string) bool { return strings.TrimSpace(g) != "" }), 400, "OIDC-only mode requires an administrator group")
	}
}

type rootInput struct{ Name, Path string }

func (s *Server) setup(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Token, Username, Password string
		Volumes                   []rootInput
		OIDC                      Identity
	}
	c := defaults()
	in.OIDC = c.OIDC
	decode(r, &in)
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	require(s.settings.Load().Revision == 0, 409, "Setup has already been completed")
	require(s.setupToken != "" && subtle.ConstantTimeCompare([]byte(s.setupToken), []byte(in.Token)) == 1, 403, "Invalid setup token. Check the server log.")
	c.OIDC = in.OIDC
	validate(&c)
	provider := s.oidcHandler(c.OIDC)
	var hash string
	name := strings.TrimSpace(in.Username)
	if !c.OIDC.Only && !s.hasLocalAdmin() {
		require(name != "" && len(name) <= 255, 400, "Choose an administrator username")
		hash = password(in.Password)
	}
	require(len(in.Volumes) <= 64 && (len(in.Volumes) > 0 || len(s.rows("SELECT 1 FROM volumes LIMIT 1")) != 0), 400, "Choose at least one storage directory")
	s.rootsMu.Lock()
	defer s.rootsMu.Unlock()
	paths := s.locations("")
	pending := make([]*os.Root, 0, len(in.Volumes))
	defer func() {
		for _, root := range pending {
			root.Close()
		}
	}()
	for i, v := range in.Volumes {
		w.Header().Set("X-Lunaris-Failed-Index", strconv.Itoa(i))
		require(strings.TrimSpace(v.Name) != "" && len(v.Name) <= 255, 400, "Choose a volume name")
		root := s.openRoot(v.Path, paths)
		pending = append(pending, root)
		s.checkSharedPath(root.Name())
		paths = append(paths, root.Name())
	}
	w.Header().Del("X-Lunaris-Failed-Index")
	ids := []string{}
	c.Revision = 1
	s.authMu.Lock()
	defer s.authMu.Unlock()
	s.tx(func(t *sql.Tx) {

		persist(t, c)
		run(t, "DELETE FROM sessions")
		run(t, "DELETE FROM flows")
		run(t, "DELETE FROM settings WHERE key='oidc'")
		if hash != "" {
			run(t, "INSERT INTO users(id,name,password,admin) VALUES(?,?,?,1)", token(), name, hash)
		}
		for i, v := range in.Volumes {
			id := token()
			ids = append(ids, id)
			run(t, "INSERT INTO volumes(id,name,root,location) VALUES(?,?,?,?)", id, strings.TrimSpace(v.Name), id, pending[i].Name())
		}
	})
	for i, root := range pending {
		s.roots[ids[i]] = root
	}
	pending = nil
	s.provider = provider
	s.setupToken = ""
	s.settings.Store(&c)
	respond(w, true)
}

func (s *Server) saveSettings(w http.ResponseWriter, r *http.Request, u user) {
	require(u.Admin, 403, "Administrator required")
	var in Settings
	// Preserve the heading font when an older client saves its appearance snapshot.
	in.Appearance.HeadingFont = s.settings.Load().Appearance.HeadingFont
	decode(r, &in)
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	old := s.settings.Load()
	require(in.Revision == old.Revision, 409, "Settings changed. Reopen settings and try again.")
	require(in.Appearance.Wallpaper == old.Appearance.Wallpaper, 400, "Use the wallpaper endpoint to change the image")
	require(in.Appearance.Icon == old.Appearance.Icon && in.Appearance.Favicon == old.Appearance.Favicon && in.Appearance.ProviderIcon == old.Appearance.ProviderIcon, 400, "Use the corresponding image endpoint to change icons")
	if in.OIDC.Secret == "" && in.OIDC.Issuer != "" && old.OIDC.Secret != "" {
		require(in.OIDC.Issuer == old.OIDC.Issuer && in.OIDC.Client == old.OIDC.Client, 400, "Re-enter the secret when changing issuer or client ID")
		in.OIDC.Secret = old.OIDC.Secret
	}
	validate(&in)
	// Display-only changes must not invalidate OIDC flows or sessions.
	previous := old.OIDC
	previous.Name = in.OIDC.Name
	changed := !reflect.DeepEqual(previous, in.OIDC)
	if changed {
		require(in.OIDC.Only || s.hasLocalAdmin(), 409, "Create or enable a local administrator before turning off OIDC-only mode")
	}
	var provider http.Handler
	if changed {
		provider = s.oidcHandler(in.OIDC)
	}
	s.authMu.Lock()
	defer s.authMu.Unlock()
	require(s.current(r).Admin, 403, "Administrator required")
	if in.DefaultStorageLimit != old.DefaultStorageLimit {
		s.mu.Lock()
		defer s.mu.Unlock()
	}
	in.Revision++
	s.tx(func(t *sql.Tx) {
		if changed {
			run(t, "DELETE FROM flows")
			run(t, "DELETE FROM sessions WHERE uid IN (SELECT id FROM users WHERE subject IS NOT NULL)")
			if in.OIDC.Only {
				run(t, "DELETE FROM sessions WHERE uid IN (SELECT id FROM users WHERE subject IS NULL)")
			}
		}
		persist(t, in)
	})
	if changed {
		s.provider = provider
	}
	s.settings.Store(&in)
	respond(w, s.settingsView())
}
func (s *Server) changeImage(w http.ResponseWriter, r *http.Request, u user, kind string) {
	require(u.Admin, 403, "Administrator required")
	var image []byte
	if r.Method == "PUT" && kind != "wallpaper" {
		image = readIcon(w, r)
	} else if r.Method == "PUT" {
		var e error
		image, e = io.ReadAll(http.MaxBytesReader(w, r.Body, 8<<20))
		require(e == nil, 413, "Maximum wallpaper size is 8 MiB")
		typ := http.DetectContentType(image)
		require(typ == "image/jpeg" || typ == "image/png" || typ == "image/webp", 400, "Choose a JPEG, PNG or WebP image")
	}
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	c := *s.settings.Load()
	require(s.current(r).Admin, 403, "Administrator required")
	require(r.URL.Query().Get("revision") == fmt.Sprint(c.Revision), 409, "Settings changed. Reopen settings and try again.")
	c.Revision++
	var path string
	if image != nil {
		path = fmt.Sprintf("/api/v1/%s?v=%d", kind, c.Revision)
	}
	s.tx(func(t *sql.Tx) {
		if kind == "wallpaper" {
			run(t, "DELETE FROM wallpaper")
			if image != nil {
				run(t, "INSERT INTO wallpaper VALUES(?)", image)
			}
			c.Appearance.Wallpaper = path
		} else {
			run(t, "DELETE FROM icons WHERE kind=?", kind)
			if image != nil {
				run(t, "INSERT INTO icons VALUES(?,?)", kind, image)
			}
			switch kind {
			case "icon":
				c.Appearance.Icon = path
			case "favicon":
				c.Appearance.Favicon = path
			case "provider-icon":
				c.Appearance.ProviderIcon = path
			}
		}
		persist(t, c)
	})
	s.settings.Store(&c)
	respond(w, s.settingsView())
}
func (s *Server) settingsRoutes() {
	s.mux.HandleFunc("POST /api/v1/setup", s.setup)
	s.route("GET /api/v1/admin/settings", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		respond(w, s.settingsView())
	})
	s.route("PUT /api/v1/admin/settings", s.saveSettings)
	for _, kind := range []string{"wallpaper", "icon", "favicon", "provider-icon"} {
		change := func(w http.ResponseWriter, r *http.Request, u user) { s.changeImage(w, r, u, kind) }
		s.route("PUT /api/v1/admin/"+kind, change)
		s.route("DELETE /api/v1/admin/"+kind, change)
		s.mux.HandleFunc("GET /api/v1/"+kind, func(w http.ResponseWriter, r *http.Request) {
			var data []byte
			if kind == "wallpaper" {
				check(s.db.QueryRow("SELECT image FROM wallpaper LIMIT 1").Scan(&data))
			} else {
				check(s.db.QueryRow("SELECT image FROM icons WHERE kind=?", kind).Scan(&data))
			}
			w.Header().Set("Content-Type", http.DetectContentType(data))
			w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
			_, _ = w.Write(data)
		})
	}
}
