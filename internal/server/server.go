package server

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
	"iter"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	_ "modernc.org/sqlite"
)

type Config struct {
	Listen            ListenAddress
	Data, StorageBase string
	origins           []url.URL
	trustedProxies    proxyTrust
}
type Server struct {
	logger                     *slog.Logger
	mailWake                   chan struct{}
	tasks                      taskQueue
	started                    time.Time
	connections, requests      atomic.Int64
	sizes                      folderSizes
	bandwidth                  sync.Map
	bandwidthMu                sync.Mutex
	events                     *eventHook
	Config                     Config
	settings                   atomic.Pointer[Settings]
	privateRules               atomic.Pointer[privateDefaults]
	settingsMu                 sync.Mutex
	authMu                     sync.RWMutex
	provider                   http.Handler
	setupToken                 string
	rootsMu                    sync.RWMutex
	instance                   *os.File
	portable                   bool
	db                         *sql.DB
	mux                        *http.ServeMux
	roots                      map[string]*os.Root
	mu                         sync.RWMutex
	approved                   map[string]int64
	quotaInterval              time.Duration
	driveTotals, accountTotals map[string]quotaSnapshot
	staging                    map[string]*resumableCopy // active local copies, protected by mu
	retiring                   sync.Map                  // moveSource -> struct{}, also read by live usage
	stop                       chan struct{}
	wg                         sync.WaitGroup
	attempts                   sync.Map
	moving                     atomic.Pointer[homeChange]
	gates                      chan struct{}
	liveSlots                  chan struct{}
	uploadBuffers              [8]uploadBuffer
	verifySlots                chan struct{}
	verifications              verificationPool
	chunkWrites                sync.Map // chunkKey -> chan struct{}, closed when the PUT releases the chunk
	jobs                       [256]sync.RWMutex
	index                      fileIndex
	media                      mediaService
	protocols                  protocolConfig
	compressors                chan struct{}
}
type object = map[string]any
type fault struct {
	Code    int
	Message string
}

func fail(code int, msg string) { panic(fault{code, msg}) }
func require(ok bool, code int, msg string) {
	if !ok {
		fail(code, msg)
	}
}
func check(err error) {
	if err != nil {
		panic(err)
	}
}

// Use checked only where an error should propagate straight to check.
func checked[T any](value T, err error) T {
	check(err)
	return value
}

func token() string          { return hex.EncodeToString(randBytes(24)) }
func randBytes(n int) []byte { p := make([]byte, n); _, err := rand.Read(p); check(err); return p }

// IDs and fingerprints accept either case. Upload manifests separately
// require lowercase digests because they are compared as literal strings.
func validHex(value string, size int) bool {
	var buf [sha256.Size]byte
	if size > len(buf) || len(value) != hex.EncodedLen(size) {
		return false
	}
	_, err := hex.Decode(buf[:], []byte(value))
	return err == nil
}

func digest(str string) string {
	sum := sha256.Sum256([]byte(str))
	return hex.EncodeToString(sum[:])
}
func now() int64 { return time.Now().Unix() }
func respond(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
func decode(r *http.Request, v any) {
	decodeJSON(r, v, 1<<20, "Invalid request")
}

// Require exactly one JSON value and a real EOF, including when the body
// reaches the byte limit part way through trailing whitespace.
func decodeJSON(r *http.Request, v any, limit int64, message string) {
	d := json.NewDecoder(http.MaxBytesReader(nil, r.Body, limit))
	d.DisallowUnknownFields()
	require(d.Decode(v) == nil && d.Decode(new(any)) == io.EOF, 400, message)
}

type executor interface {
	Exec(string, ...any) (sql.Result, error)
}

func run(db executor, q string, args ...any) sql.Result {
	return checked(db.Exec(q, args...))
}
func rowsAffected(result sql.Result) int64 {
	return checked(result.RowsAffected())
}

func (s *Server) tx(fn func(*sql.Tx)) {
	t := checked(s.db.Begin())
	defer t.Rollback()
	fn(t)
	check(t.Commit())
}

// An optional row leaves the destinations untouched when absent. All
// other errors, including malformed stored values, follow the usual path.
func scanOptional(row *sql.Row, dest ...any) bool {
	err := row.Scan(dest...)
	if err == sql.ErrNoRows {
		return false
	}
	check(err)
	return true
}

// Use a single-column query when only the presence of a row matters.
func (s *Server) exists(query string, args ...any) bool {
	var value any
	return scanOptional(s.db.QueryRow(query, args...), &value)
}

func stringSet(values []string) map[string]bool {
	set := make(map[string]bool, len(values))
	for _, value := range values {
		set[value] = true
	}
	return set
}

// Bind JSON as text for SQLite's JSON functions and stored settings.
func jsonText(value any) string {
	return string(checked(json.Marshal(value)))
}

func (s *Server) query(q string, args ...any) iter.Seq[*sql.Rows] {
	return s.queryContext(context.Background(), q, args...)
}

// Close the cursor on exhaustion, early return or a failed scan. Finish
// iterating before starting a nested query.
func (s *Server) queryContext(ctx context.Context, q string, args ...any) iter.Seq[*sql.Rows] {
	return func(yield func(*sql.Rows) bool) {
		rows := checked(s.db.QueryContext(ctx, q, args...))
		defer rows.Close()
		for rows.Next() {
			if !yield(rows) {
				return
			}
		}
		check(rows.Err())
	}
}

// Read a single text column without building a map for every ID or path.
// Close the result before callers start changing the selected rows.
func (s *Server) textColumn(query string, args ...any) []string {
	var values []string
	var value string
	for row := range s.query(query, args...) {
		check(row.Scan(&value))
		values = append(values, value)
	}
	return values
}

func (s *Server) rows(q string, args ...any) []object {
	rows := checked(s.db.Query(q, args...))
	defer rows.Close()
	keys := checked(rows.Columns())
	out := []object{}
	// Scan destinations are reusable. Each output map stores the values, not pointers.
	vals := make([]any, len(keys))
	dest := make([]any, len(keys))
	for i := range keys {
		dest[i] = &vals[i]
	}
	for rows.Next() {
		check(rows.Scan(dest...))
		m := make(object, len(keys))
		for i, k := range keys {
			m[k] = vals[i]
		}
		out = append(out, m)
	}
	check(rows.Err())
	return out
}

func New(ui fs.FS) (*Server, error) { return openServer(ui, false, os.Stderr) }

func openServer(ui fs.FS, prepare bool, output io.Writer) (s *Server, err error) {
	s = &Server{started: time.Now(), approved: map[string]int64{}, mux: http.NewServeMux(), roots: map[string]*os.Root{}, stop: make(chan struct{}), gates: make(chan struct{}, 4)}
	defer func() {
		if e := recover(); e != nil {
			err = fmt.Errorf("startup: %v", e)
		}
		if err != nil {
			s.Close()
		}
	}()
	s.logger = serverLogger(output, os.Getenv("LUNARIS_LOG_LEVEL"))
	s.liveSlots = make(chan struct{}, 4)
	s.Config = environment()
	s.lockData()
	switch os.Getenv("LUNARIS_PORTABLE_IDENTITIES") {
	case "", "0", "1":
	default:
		fail(400, "LUNARIS_PORTABLE_IDENTITIES must be 0 or 1")
	}
	s.quotaInterval = 30 * time.Second
	if raw := os.Getenv("LUNARIS_QUOTA_RECHECK"); raw != "" {
		d, e := time.ParseDuration(raw)
		require(e == nil && d >= 0 && d <= 5*time.Minute, 400, "LUNARIS_QUOTA_RECHECK must be a duration from 0 to 5m")
		s.quotaInterval = d
	}
	s.driveTotals = make(map[string]quotaSnapshot)
	s.accountTotals = make(map[string]quotaSnapshot)
	u := url.URL{Scheme: "file", Path: filepath.Join(s.Config.Data, "lunaris.db")}
	var e error
	// Explicit transactions write. Acquire the writer before any validation
	// reads so the busy timeout applies even when the indexer is committing.
	s.db, e = sql.Open("sqlite", u.String()+"?_txlock=immediate&_pragma=busy_timeout(10000)&_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)")
	check(e)
	s.db.SetMaxOpenConns(8)
	run(s.db, schema)
	// Preserve existing saved URLs and stars as the personal library expands.
	if s.exists("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shared_favourites'") {
		s.tx(func(t *sql.Tx) {
			run(t, `INSERT INTO shared_library(id,uid,kind,fid,direct,link,label,folder,created)
				SELECT id,uid,'favourites',fid,direct,link,label,folder,created FROM shared_favourites`)
			run(t, "DROP TABLE shared_favourites")
		})
	}
	if !s.exists("SELECT 1 FROM pragma_table_info('direct_shares') WHERE name='rights'") {
		s.tx(func(t *sql.Tx) {
			run(t, "ALTER TABLE direct_shares ADD COLUMN rights INTEGER NOT NULL DEFAULT 1")
			run(t, "ALTER TABLE direct_shares ADD COLUMN via TEXT REFERENCES direct_shares(id) ON DELETE CASCADE")
		})
	}
	run(s.db, "CREATE INDEX IF NOT EXISTS direct_via ON direct_shares(via)")
	// Before Upload was separate, every folder editor could add files.
	if !s.exists("SELECT 1 FROM settings WHERE key='direct_upload'") {
		s.tx(func(t *sql.Tx) {
			run(t, "UPDATE direct_shares SET rights=rights|? WHERE identity LIKE 'dir:%' AND rights & ? != 0", directUpload, directEdit)
			run(t, "INSERT INTO settings VALUES('direct_upload','1')")
		})
	}
	// Older public links have a four-bit CHECK constraint. Preserve their
	// grants verbatim when making room for the opt-in review permission.
	if s.exists("SELECT 1 FROM sqlite_schema WHERE name='share_permissions' AND sql LIKE '%BETWEEN 1 AND 15%'") {
		s.tx(func(t *sql.Tx) {
			run(t, "ALTER TABLE share_permissions RENAME TO old_share_permissions")
			run(t, sharePermissionsSchema)
			run(t, "INSERT INTO share_permissions SELECT share,rights FROM old_share_permissions")
			run(t, "DROP TABLE old_share_permissions")
		})
	}
	if !s.exists("SELECT 1 FROM settings WHERE key='move_right'") {
		s.tx(func(t *sql.Tx) {
			run(t, "UPDATE grants SET rights=rights|? WHERE rights&?<>0", Move, Delete)
			run(t, "INSERT INTO settings VALUES('move_right','1')")
		})
	}
	s.loadSettings()
	s.loadPrivateDefaults()
	run(s.db, shareSetSchema)
	if prepare {
		require(!s.exists("SELECT 1 FROM backup_manifest LIMIT 1"), 409, "Backup already prepared. Start the server to verify it first.")
		s.backupManifest(false)
		return s, nil
	}
	s.recoverHomeCopies()
	s.backupManifest(true)
	// Links created before guest permissions only allowed downloads.
	run(s.db, "INSERT OR IGNORE INTO share_permissions(share,rights) SELECT id,? FROM shares", guestGet)
	// Older installations only know when a transfer started. Give each
	// existing upload a full inactivity window once, without resetting it
	// on subsequent restarts.
	run(s.db, `INSERT OR IGNORE INTO upload_activity(id,touched)
 SELECT id,? FROM uploads WHERE state IN ('active','publishing') AND policy NOT IN ('guest','extract')
 AND NOT EXISTS (SELECT 1 FROM transient_uploads WHERE id=uploads.id)`, now())
	// A server copy keeps its reservation until its owning job resumes or
	// terminates. Other single-request writes cannot survive a disconnect.
	run(s.db, `UPDATE uploads SET state='abandoned' WHERE state='guest'
 AND NOT EXISTS (SELECT 1 FROM job_copies WHERE id=uploads.id AND job IS NOT NULL)`)
	// Retire personal styling on upgrade. Keep the account's colour mode and transfer settings.
	run(s.db, "DELETE FROM preferences WHERE kind='appearance'")
	s.importOwnership()
	s.healthRoutes()
	s.settingsRoutes()
	s.authRoutes()
	s.appPasswordRoutes()
	s.preferenceRoutes()
	s.adminRoutes()
	s.ruleRoutes()
	s.historyRoutes()
	s.libraryRoutes()
	s.incomingRoutes()
	s.fileRoutes()
	s.taskRoutes()
	s.pruneRoutes()
	s.linkRoutes()
	s.directShareRoutes()
	s.shareBrowserRoutes()
	s.emailRoutes()
	s.storageRoute("GET /api/v1/admin/overview", s.overview)
	s.storageRoute("GET /api/v1/admin/storage", s.storageAnalysis)
	s.route("GET /api/v1/admin/audit", s.auditLog)
	s.storageRoute("GET /api/v1/access", s.accessSummary)
	s.guestTransferRoutes()
	s.transferRoutes()
	s.indexRoutes()
	s.mediaRoutes()
	s.textRoutes()
	s.mux.Handle("/api/", http.NotFoundHandler())
	s.mux.Handle("GET /settings/appearance", http.RedirectHandler("/settings/account", http.StatusFound))
	// Only known workspace routes serve the SPA. Admin data stays behind the authenticated API.
	for _, path := range []string{"/{$}", "/item/{id}", "/drive/{id}", "/s/{token}", "/shared", "/shared/{id}", "/download/{id}", "/settings", "/settings/account", "/settings/browsing", "/settings/private-files", "/settings/sharing", "/settings/transfers", "/settings/shortcuts", "/transfers", "/recent", "/collections/{id}", "/favourites", "/history", "/admin", "/admin/users", "/admin/groups", "/admin/volumes",
		"/admin/email", "/admin/overview", "/admin/audit", "/admin/settings", "/admin/appearance", "/admin/branding", "/admin/sign-in", "/admin/server"} {
		s.mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			u := s.current(r)
			if strings.HasPrefix(r.URL.Path, "/download/") && u.ID != "" {
				http.Redirect(w, r, "/api/v1/downloads/"+url.PathEscape(r.PathValue("id")), http.StatusFound)
				return
			}
			s.allowProfilePicture(w, u)
			theme := "system"
			if u.ID != "" {
				theme = s.preferences(u.ID).Theme
			}
			serveApp(w, ui, s.settings.Load().Appearance, theme)
		})
	}
	s.mux.Handle("/", http.FileServerFS(ui))
	// Recovered jobs and expiry must see the same locks as live clients.
	s.loadDAVLocks()
	s.recoverFileChanges()
	s.startEventHook()
	s.startIndex()
	s.startTasks()
	s.startProtocols()
	s.wg.Go(func() {
		for {
			s.sweep()
			select {
			case <-s.stop:
				return
			case <-time.After(time.Minute):
			}
		}
	})
	s.portable = os.Getenv("LUNARIS_PORTABLE_IDENTITIES") == "1"
	s.Logger().Info("Server initialized", "setup_required", s.setupToken != "", "shared_roots", len(s.roots),
		"oidc", s.settings.Load().OIDC.Issuer != "", "webdav", s.protocols.dav, "sftp", s.protocols.listener != nil,
		"ffmpeg", s.media.ffmpeg != "", "ffprobe", s.media.ffprobe != "", "exiftool", s.media.exiftool != "",
		"duration", time.Since(s.started).Round(time.Millisecond))
	return s, nil
}
func (s *Server) Close() {
	close(s.stop)
	if s.tasks.shutdown != nil {
		s.tasks.shutdown()
	}
	if s.events != nil {
		s.events.cancel()
	}
	if s.protocols.listener != nil {
		s.protocols.listener.Close()
	}
	if s.index.cancel != nil {
		s.index.cancel()
	}
	s.wg.Wait()
	if s.media.disk != nil {
		s.media.disk.root.Close()
	}
	if s.portable && s.settings.Load().Revision > 0 {
		func() {
			defer func() {
				if e := recover(); e != nil {
					s.Logger().Error("Preparing portable identities failed", "reason", logReason(e))
				}
			}()
			s.backupManifest(false)
		}()
	}
	for _, r := range s.roots {
		r.Close()
	}
	if s.db != nil {
		s.db.Close()
	}
	if s.instance != nil {
		s.instance.Close()
	}
}
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.requests.Add(1)
	defer s.requests.Add(-1)
	start := time.Now()
	response := &loggedResponse{ResponseWriter: w}
	w = response
	defer func() {
		if response.status == 0 && response.failure == nil {
			response.status = http.StatusOK
		}
		s.logRequest(r, response, start)
	}()
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Cache-Control", "private, no-store")
	if strings.HasPrefix(r.URL.Path, "/s/") || strings.HasPrefix(r.URL.Path, "/api/v1/public/") {
		h.Set("X-Robots-Tag", "noindex, nofollow")
	}
	defer func() {
		if e := recover(); e != nil {
			response.failure = e
			if e == http.ErrAbortHandler {
				panic(e)
			}
			f := asFault(e)
			if _, expected := e.(fault); !expected && f.Code == 500 && r.Context().Err() == nil {
				response.source = failureSite()
			}
			if r.Method == "GET" && strings.Contains(r.Header.Get("Accept"), "text/html") &&
				(strings.HasPrefix(r.URL.Path, "/api/v1/downloads/") ||
					publicAction(r) == "/download") {
				href, label := "/", "Back to Files"
				if token := r.PathValue("token"); token != "" {
					href, label = "/s/"+url.PathEscape(token), "Back to shared files"
				}
				h.Del("Content-Disposition")
				h.Del("Content-Length")
				h.Set("Content-Type", "text/html; charset=utf-8")
				w.WriteHeader(f.Code)
				fmt.Fprintf(w, `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Download unavailable</title><style>html{color-scheme:light dark}body{font:1rem/1.6 system-ui;margin:16vh auto;padding:1.5rem;max-width:32rem}h1{letter-spacing:-.03em}a{color:light-dark(#643fc1,#cdbdf2)}</style>
<main><h1>Download unavailable</h1><p>Try again or ask the sender for an updated link.</p><a href="%s">%s</a></main></html>`, html.EscapeString(href), label)
				return
			}
			h.Set("Content-Type", "application/json")
			w.WriteHeader(f.Code)
			respond(w, object{"error": f.Message})
		}
	}()
	// Authentication and origin fields must have a single interpretation
	// for the API and WebDAV, even across different proxy stacks.
	auth := r.Header.Values("Authorization")
	require(len(auth) == 0 || len(auth) == 1 && strings.TrimSpace(auth[0]) != "", 400, "Invalid authorization header")
	// Internal probes use the listener address, including on Unix sockets.
	if (r.Method == "GET" || r.Method == "HEAD") && (r.URL.Path == "/healthz" || r.URL.Path == "/readyz") {
		s.mux.ServeHTTP(w, r)
		return
	}
	dav := s.protocols.dav && davRoute(r)
	if dav {
		r.Pattern = "webdav"
	}
	r = s.withOrigin(r, dav)
	if dav {
		s.serveDAV(w, r)
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		marker := r.Header.Values("X-Lunaris")
		require(len(marker) == 1 && marker[0] == "1", 403, "Invalid origin")
		s.checkOrigin(r)
	}
	if r.Method == "POST" {
		_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(2 * time.Minute))
		defer http.NewResponseController(w).SetReadDeadline(time.Time{})
	}
	s.mux.ServeHTTP(w, r)
}

// Browsers supply Origin or Fetch Metadata. Native clients can omit
// both. Never infer the public origin from client-supplied proxy headers.
func (s *Server) checkOrigin(r *http.Request) {
	if origin := r.Header.Values("Origin"); len(origin) != 0 {
		require(len(origin) == 1 && origin[0] == publicOrigin(r), 403, "Origin does not match the request URL")
	}
	if site := r.Header.Values("Sec-Fetch-Site"); len(site) != 0 {
		require(len(site) == 1 && (site[0] == "same-origin" || site[0] == "none"), 403, "Invalid origin")
	}
}

// Only these API entry points may supply their own authentication policy.
// Setup, OIDC callbacks and share tokens are checked by
// their respective handlers. Check the registration once at startup.
func (s *Server) entryRoute(pattern string, fn http.HandlerFunc) {
	switch pattern {
	case "GET /api/v1/me", "POST /api/v1/login", "POST /api/v1/logout",
		"POST /api/v1/setup", "POST /api/v1/setup/oidc-test",
		"GET /api/v1/oidc", "GET /api/v1/oidc/callback",
		"GET /api/v1/icon", "GET /api/v1/dark-icon", "GET /api/v1/favicon", "GET /api/v1/dark-provider-icon",
		"GET /api/v1/provider-icon", "GET /api/v1/wallpaper":
	default:
		_, path, _ := strings.Cut(pattern, " ")
		if !withinPath("/api/v1/public/{token}", path) {
			panic("register private API handlers with route or storageRoute: " + pattern)
		}
	}
	s.mux.HandleFunc(pattern, fn)
}

type endpoint func(http.ResponseWriter, *http.Request, user)

func (s *Server) route(pattern string, fn endpoint) {
	_, path, _ := strings.Cut(pattern, " ")
	admin := withinPath("/api/v1/admin", path)
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		u := s.current(r)
		require(u.ID != "", 401, "Sign in required")
		if response, ok := w.(*loggedResponse); ok {
			response.actor = u.ID
		}
		if admin {
			require(u.Admin && u.device == nil, 403, "Administrator required")
		}
		fn(w, r, u)
	})
}

// Pin directory handles through streaming and integrity checks. Settings writes
// and authentication remain independent of long-running storage requests.
func (s *Server) storageRoute(pattern string, fn endpoint) {
	fn = s.metered(pattern, fn)
	s.route(pattern, func(w http.ResponseWriter, r *http.Request, u user) {
		s.rootsMu.RLock()
		defer s.rootsMu.RUnlock()
		u.home = s.openHome(u.ID)
		if u.home != nil {
			defer u.home.Root.Close()
		}
		fn(w, r, u)
	})
}

func asFault(e any) fault {
	f := fault{500, "Operation failed"}
	switch v := e.(type) {
	case fault:
		f = v
	case error:
		switch {
		case errors.Is(v, fs.ErrNotExist), errors.Is(v, sql.ErrNoRows):
			f = fault{404, "Not found"}
		case errors.Is(v, fs.ErrPermission):
			f = fault{403, "Permission denied"}
		case errors.Is(v, syscall.ENOSPC), errors.Is(v, syscall.EDQUOT):
			f = fault{507, "Server storage is full"}
		case errors.Is(v, syscall.EROFS):
			f = fault{403, "Server storage is read-only"}
		case errors.Is(v, fs.ErrExist), strings.Contains(v.Error(), "UNIQUE constraint"):
			f = fault{409, "Name already in use"}
		case strings.Contains(v.Error(), "FOREIGN KEY constraint"):
			f = fault{409, "Record is still in use"}
		}
	}
	return f
}
