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
	ShowUploadProgress, ShowNowPlaying           bool
	AppName, TabTitle, LoginTitle, LoginSubtitle string
	Icon, DarkIcon, Favicon                      string
	ProviderIcon, DarkProviderIcon               string
	Style
	Wallpaper       string
	WallpaperHidden bool
}

type Style struct {
	Base, Accent, Font, HeadingFont, Background string
	Blur, Opacity                               int
	Palette
}

// Base and Accent remain the light theme's required fields. An empty
// optional colour follows the base or accent of its own theme.
type Palette struct {
	DarkBase, DarkAccent                                string
	Sidebar, Surface, Selection, Folder                 string
	DarkSidebar, DarkSurface, DarkSelection, DarkFolder string
}

// Published snapshots are immutable. The client receives a copy without credentials.
type Settings struct {
	Revision             int64
	SessionHours         int
	PasswordPolicies     PasswordPolicies
	DefaultStorageLimit  int64
	UploadInactivityDays int
	UploadRetries        int
	UploadConcurrency    UploadConcurrency
	WebDAVBlockDSStore   bool
	FinderMetadata       FinderMetadataSettings
	ThumbnailCacheMB     int64
	RAWPreviews          RawPreviewSettings
	Browsing             BrowseDefaults
	OIDC                 Identity
	Appearance           Appearance
}

const defaultAccent = "#7447dc"

func defaults() Settings {
	return Settings{SessionHours: 168, UploadInactivityDays: 7, UploadRetries: 6, ThumbnailCacheMB: 512,
		WebDAVBlockDSStore: true,
		FinderMetadata:     FinderMetadataSettings{LimitMiB: 256, ExpiryDays: 90},
		UploadConcurrency:  UploadConcurrency{Hashing: 2, RegisterAhead: 2, Parallel: 4, Verifying: 2, Chunks: 3, MaxParallel: 6, MaxChunks: 8, ServerVerifications: 4},
		PasswordPolicies:   PasswordPolicies{Accounts: PasswordPolicy{MinBytes: 12}, SharedLinks: PasswordPolicy{MinBytes: 12}},
		RAWPreviews:        RawPreviewSettings{MaxFileMiB: defaultRawMiB, TimeoutSeconds: 30, Concurrency: 1},
		Browsing:           BrowseDefaults{Sort: "name"}, OIDC: Identity{Claim: "groups", Scopes: []string{"openid", "profile", "email", "groups"}},
		Appearance: Appearance{ShowUploadProgress: true, ShowNowPlaying: true, Style: Style{
			Base: "#ffffff", Accent: defaultAccent, Font: "Inter", HeadingFont: "Inter", Blur: 22, Opacity: 100,
			Palette: Palette{DarkBase: "#191c25", DarkAccent: defaultAccent},
		}}}
}
func canonical(p string) string {
	abs, e := filepath.Abs(p)
	check(e)
	real, e := filepath.EvalSymlinks(abs)
	check(e)
	return real
}

func flagEnabled(value string) bool {
	return value == "1" || strings.EqualFold(value, "true")
}

func envFlag(name string) bool {
	value := os.Getenv(name)
	if flagEnabled(value) {
		return true
	}
	require(value == "" || value == "0" || strings.EqualFold(value, "false"), 400, name+" must be 0, 1, false or true")
	return false
}

func environment() Config {
	addr, e := ParseListen(os.Getenv("LUNARIS_LISTEN"))
	check(e)
	c := Config{Listen: addr, Data: os.Getenv("LUNARIS_DATA_DIR"), origins: publicOrigins(os.Getenv("LUNARIS_PUBLIC_URL")), StorageBase: os.Getenv("LUNARIS_STORAGE_BASE")}
	c.trustedProxies = parseTrustedProxies(os.Getenv("LUNARIS_TRUSTED_PROXIES"), addr)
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
	return s.exists("SELECT 1 FROM users WHERE subject IS NULL AND disabled=0 AND admin=1 LIMIT 1")
}
func (s *Server) loadSettings() {
	c := defaults()
	var raw string
	e := s.db.QueryRow("SELECT value FROM settings WHERE key='runtime'").Scan(&raw)
	if e == sql.ErrNoRows {
		s.setupToken = token()
	} else {
		check(e)
		// A legacy Base tinted only the sidebar. Keep the original white
		// workspace for the old default, and carry custom colours forward.
		c.Appearance.DarkBase = ""
		check(json.Unmarshal([]byte(raw), &c))
		if c.Appearance.DarkBase == "" {
			a := &c.Appearance
			a.DarkAccent = a.Accent
			if strings.EqualFold(a.Base, "#e7ebfd") {
				a.Base = defaults().Appearance.Base
				a.DarkBase = defaults().Appearance.DarkBase
			} else {
				a.DarkBase = a.Base
			}
		}
		require(c.Revision > 0, 500, "Invalid stored settings")
		c.PasswordPolicies.validate()
		c.UploadConcurrency.validate()
		c.FinderMetadata.validate()
		c.RAWPreviews.validate()
	}
	s.settings.Store(&c)
	s.verifications.configure(c.UploadConcurrency.ServerVerifications)
	s.loadRoots()
}
func persist(t *sql.Tx, c Settings) {
	encoded := jsonText(c)
	if c.Revision == 1 {
		run(t, "INSERT INTO settings VALUES('runtime',?)", encoded)
	} else {
		run(t, "UPDATE settings SET value=? WHERE key='runtime'", encoded)
	}
}
func (s *Server) settingsView(r *http.Request) object {
	c := *s.settings.Load()
	hasSecret := c.OIDC.Secret != ""
	c.OIDC.Secret = ""
	return object{"settings": c, "hasSecret": hasSecret, "callback": callbackURL(r), "storageBase": s.Config.StorageBase, "personalBase": s.personalBase()}
}

var color = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)
var gradient = regexp.MustCompile(`^(linear|radial|conic)-gradient\([a-zA-Z0-9#.,% +\-()]+\)$`)

func displayText(value string, limit int) string {
	value = strings.TrimSpace(value)
	require(utf8.RuneCountInString(value) <= limit && strings.IndexFunc(value, unicode.IsControl) < 0, 400, fmt.Sprintf("Use a single line of up to %d characters", limit))
	return value
}
func validateStyle(a *Style) {
	for _, value := range []string{a.Base, a.Accent, a.DarkBase, a.DarkAccent} {
		require(color.MatchString(value), 400, "Use six-digit hex colours")
	}
	for _, value := range []string{a.Sidebar, a.Surface, a.Selection, a.Folder, a.DarkSidebar, a.DarkSurface, a.DarkSelection, a.DarkFolder} {
		require(value == "" || color.MatchString(value), 400, "Use six-digit hex colours or leave the colour automatic")
	}
	require(a.Opacity >= 80 && a.Opacity <= 100 && a.Blur >= 0 && a.Blur <= 80, 400, "Invalid opacity or blur")
	a.Font = strings.TrimSpace(a.Font)
	a.HeadingFont = strings.TrimSpace(a.HeadingFont)
	for _, font := range []string{a.Font, a.HeadingFont} {
		require(len(font) > 0 && len(font) <= 128 && !strings.ContainsAny(font, "();{}") && strings.IndexFunc(font, unicode.IsControl) < 0, 400, "Invalid font family")
	}
	require(a.Background == "" || color.MatchString(a.Background) || len(a.Background) <= 512 && gradient.MatchString(a.Background) && !strings.Contains(strings.ToLower(a.Background), "url"), 400, "Use a hex colour or CSS gradient")
}
func validate(c *Settings) {
	c.PasswordPolicies.validate()
	require(c.SessionHours >= 1 && c.SessionHours <= 8760, 400, "Session lifetime must be 1–8760 hours")
	validateLimit(c.DefaultStorageLimit)
	require(c.UploadRetries >= 0 && c.UploadRetries <= 10, 400, "Upload retries must be 0–10")
	c.UploadConcurrency.validate()
	require(c.UploadInactivityDays >= 0 && c.UploadInactivityDays <= 3650, 400, "Upload inactivity must be 0–3650 days")
	c.FinderMetadata.validate()
	require(c.ThumbnailCacheMB >= 0 && c.ThumbnailCacheMB <= 1<<20, 400, "Thumbnail cache limit must be 0–1,048,576 MB")
	c.RAWPreviews.validate()
	c.Browsing.validate()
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

// Call with settingsMu held.
func (s *Server) requireSetupToken(value string) {
	require(s.settings.Load().Revision == 0, 409, "Setup has already been completed")
	require(s.setupToken != "" && subtle.ConstantTimeCompare([]byte(s.setupToken), []byte(value)) == 1, 403, "Invalid setup token. Check the server log.")
}

func (s *Server) setup(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Token, Username, Password, PersonalBase string
		Volumes                                 []rootInput
		OIDC                                    Identity
	}
	c := defaults()
	in.OIDC = c.OIDC
	decode(r, &in)
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	s.requireSetupToken(in.Token)
	c.OIDC = in.OIDC
	validate(&c)
	provider := s.oidcHandler(c.OIDC)
	var hash string
	name := strings.TrimSpace(in.Username)
	if !c.OIDC.Only && !s.hasLocalAdmin() {
		require(name != "" && len(name) <= 255, 400, "Choose an administrator username")
		hash = c.PasswordPolicies.Accounts.hash(in.Password)
	}
	require(len(in.Volumes) <= 64 && (len(in.Volumes) > 0 || s.exists("SELECT 1 FROM volumes LIMIT 1")), 400, "Choose at least one storage directory")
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
	markers := make([]string, len(pending))
	for i, root := range pending {
		w.Header().Set("X-Lunaris-Failed-Index", strconv.Itoa(i))
		markers[i] = s.rootMarker(root, true)
	}
	if in.PersonalBase == "" && len(pending) > 0 && len(paths) == len(pending)+1 && s.personalBase() == "" {
		in.PersonalBase = pending[0].Name()
	}
	var private privateBase
	if in.PersonalBase != "" {
		w.Header().Set("X-Lunaris-Failed-Index", "-1")
		require(!s.exists("SELECT 1 FROM homes LIMIT 1"), 409, "Finish setup with the existing location, then move private files under Volumes.")
		private = s.prepareBase(in.PersonalBase, paths)
		defer private.root.Close()
	}
	w.Header().Del("X-Lunaris-Failed-Index")
	ids := []string{}
	c.Revision = 1
	s.authMu.Lock()
	defer s.authMu.Unlock()
	s.tx(func(t *sql.Tx) {

		persist(t, c)
		if private.root != nil {
			private.save(t, "", false)
		}
		run(t, "DELETE FROM sessions")
		run(t, "DELETE FROM app_passwords")
		run(t, "DELETE FROM flows")
		run(t, "DELETE FROM settings WHERE key='oidc'")
		if hash != "" {
			run(t, "INSERT INTO users(id,name,password,admin) VALUES(?,?,?,1)", token(), name, hash)
		}
		for i, v := range in.Volumes {
			id := token()
			ids = append(ids, id)
			storeMarker(t, pending[i], markers[i])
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
	s.refreshMountDrives()
	s.refreshIndex("")
	respond(w, true)
}

func (o *Identity) retainSecret(previous Identity) {
	if o.Secret == "" && o.Issuer != "" && previous.Secret != "" {
		require(o.Issuer == previous.Issuer && o.Client == previous.Client, 400, "Re-enter the secret when changing issuer or client ID")
		o.Secret = previous.Secret
	}
}

func (s *Server) saveSettings(w http.ResponseWriter, r *http.Request, u user) {
	require(u.Admin, 403, "Administrator required")
	var in Settings
	old := s.settings.Load()
	// Older clients omit these fields from a full settings snapshot.
	in.PasswordPolicies = old.PasswordPolicies
	in.UploadInactivityDays = old.UploadInactivityDays
	in.UploadRetries = old.UploadRetries
	in.UploadConcurrency = old.UploadConcurrency
	in.WebDAVBlockDSStore = old.WebDAVBlockDSStore
	in.FinderMetadata = old.FinderMetadata
	in.ThumbnailCacheMB = old.ThumbnailCacheMB
	in.RAWPreviews = old.RAWPreviews
	in.Browsing = old.Browsing
	in.Appearance.ShowNowPlaying = old.Appearance.ShowNowPlaying
	in.Appearance.HeadingFont = old.Appearance.HeadingFont
	in.Appearance.Palette = old.Appearance.Palette
	in.Appearance.WallpaperHidden = old.Appearance.WallpaperHidden
	in.Appearance.DarkIcon = old.Appearance.DarkIcon
	in.Appearance.DarkProviderIcon = old.Appearance.DarkProviderIcon
	decode(r, &in)
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	require(in.Revision == old.Revision && old.Revision == s.settings.Load().Revision, 409, "Settings changed. Reopen settings and try again.")
	require(in.Appearance.Wallpaper == old.Appearance.Wallpaper, 400, "Use the wallpaper endpoint to change the image")
	require(!in.Appearance.WallpaperHidden || in.Appearance.Wallpaper != "", 400, "No uploaded wallpaper to hide")
	require(in.Appearance.Icon == old.Appearance.Icon && in.Appearance.DarkIcon == old.Appearance.DarkIcon &&
		in.Appearance.Favicon == old.Appearance.Favicon && in.Appearance.DarkProviderIcon == old.Appearance.DarkProviderIcon &&
		in.Appearance.ProviderIcon == old.Appearance.ProviderIcon, 400, "Use the corresponding image endpoint to change icons")
	in.OIDC.retainSecret(old.OIDC)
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
	if in.DefaultStorageLimit != old.DefaultStorageLimit || in.UploadInactivityDays != old.UploadInactivityDays ||
		in.WebDAVBlockDSStore != old.WebDAVBlockDSStore || in.FinderMetadata != old.FinderMetadata {
		s.mu.Lock()
		defer s.mu.Unlock()
	}
	in.Revision++
	s.tx(func(t *sql.Tx) {
		if changed {
			run(t, "DELETE FROM flows")
			run(t, "DELETE FROM sessions WHERE uid IN (SELECT id FROM users WHERE subject IS NOT NULL)")
			run(t, "DELETE FROM app_passwords WHERE uid IN (SELECT id FROM users WHERE subject IS NOT NULL)")
			if in.OIDC.Only {
				run(t, "DELETE FROM sessions WHERE uid IN (SELECT id FROM users WHERE subject IS NULL)")
				run(t, "DELETE FROM app_passwords WHERE uid IN (SELECT id FROM users WHERE subject IS NULL)")
			}
		}
		persist(t, in)
	})
	if changed {
		s.provider = provider
	}
	s.settings.Store(&in)
	if in.FinderMetadata != old.FinderMetadata && s.protocols.finder != nil {
		// Removing old layouts can involve many files. Keep it off the save request.
		s.wg.Go(s.trimFinderMetadata)
	}
	if in.UploadConcurrency.ServerVerifications != old.UploadConcurrency.ServerVerifications {
		s.verifications.configure(in.UploadConcurrency.ServerVerifications)
	}
	if in.RAWPreviews != old.RAWPreviews {
		s.media.raw.configure(in.RAWPreviews)
	}
	if in.ThumbnailCacheMB != old.ThumbnailCacheMB && s.media.disk != nil {
		s.media.disk.resize(in.ThumbnailCacheMB << 20)
	}
	if s.media.disk != nil && in.ThumbnailCacheMB > 0 && (in.RAWPreviews.MaxFileMiB > old.RAWPreviews.MaxFileMiB || in.RAWPreviews.TimeoutSeconds > old.RAWPreviews.TimeoutSeconds) {
		signalIndex(s.media.disk.rescan)
	}
	s.audit(u.ID, "Change server settings", "")
	respond(w, s.settingsView(r))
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
			c.Appearance.WallpaperHidden = false
		} else {
			run(t, "DELETE FROM icons WHERE kind=?", kind)
			if image != nil {
				run(t, "INSERT INTO icons VALUES(?,?)", kind, image)
			}
			switch kind {
			case "icon":
				c.Appearance.Icon = path
			case "dark-icon":
				c.Appearance.DarkIcon = path
			case "favicon":
				c.Appearance.Favicon = path
			case "dark-provider-icon":
				c.Appearance.DarkProviderIcon = path
			case "provider-icon":
				c.Appearance.ProviderIcon = path
			}
		}
		persist(t, c)
	})
	s.settings.Store(&c)
	s.audit(u.ID, "Change server image", kind)
	respond(w, s.settingsView(r))
}
func (s *Server) settingsRoutes() {
	s.entryRoute("POST /api/v1/setup", s.setup)
	s.route("GET /api/v1/admin/settings", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		respond(w, s.settingsView(r))
	})
	s.route("PUT /api/v1/admin/settings", s.saveSettings)
	for _, kind := range []string{"wallpaper", "icon", "dark-icon", "favicon", "dark-provider-icon", "provider-icon"} {
		change := func(w http.ResponseWriter, r *http.Request, u user) { s.changeImage(w, r, u, kind) }
		s.route("PUT /api/v1/admin/"+kind, change)
		s.route("DELETE /api/v1/admin/"+kind, change)
		s.entryRoute("GET /api/v1/"+kind, func(w http.ResponseWriter, r *http.Request) {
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
