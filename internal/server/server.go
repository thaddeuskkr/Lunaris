package server

import (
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
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	_ "modernc.org/sqlite"
)

type Config struct{ Listen, Data, URL, StorageBase string }
type Server struct {
	Config     Config
	settings   atomic.Pointer[Settings]
	settingsMu sync.Mutex
	authMu     sync.RWMutex
	provider   http.Handler
	setupToken string
	rootsMu    sync.RWMutex
	db         *sql.DB
	mux        *http.ServeMux
	roots      map[string]*os.Root
	mu         sync.RWMutex
	approved   map[string]int64
	stop       chan struct{}
	wg         sync.WaitGroup
	attempts   sync.Map
	gates      chan struct{}
	locks      [256]sync.Mutex
	jobs       [256]sync.RWMutex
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
func token() string            { return hex.EncodeToString(randBytes(24)) }
func randBytes(n int) []byte   { p := make([]byte, n); _, err := rand.Read(p); check(err); return p }
func digest(str string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(str))) }
func now() int64               { return time.Now().Unix() }
func respond(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
func decode(r *http.Request, v any) {
	d := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	d.DisallowUnknownFields()
	require(d.Decode(v) == nil && d.Decode(new(any)) == io.EOF, 400, "Invalid request")
}

type executor interface {
	Exec(string, ...any) (sql.Result, error)
}

func run(db executor, q string, args ...any) sql.Result {
	res, err := db.Exec(q, args...)
	check(err)
	return res
}
func (s *Server) tx(fn func(*sql.Tx)) {
	t, err := s.db.Begin()
	check(err)
	defer t.Rollback()
	fn(t)
	check(t.Commit())
}
func (s *Server) rows(q string, args ...any) []object {
	rows, err := s.db.Query(q, args...)
	check(err)
	defer rows.Close()
	keys, err := rows.Columns()
	check(err)
	out := []object{}
	for rows.Next() {
		vals := make([]any, len(keys))
		for i := range vals {
			vals[i] = new(any)
		}
		check(rows.Scan(vals...))
		m := object{}
		for i, k := range keys {
			m[k] = *vals[i].(*any)
		}
		out = append(out, m)
	}
	check(rows.Err())
	return out
}

func New(ui fs.FS) (s *Server, err error) {
	s = &Server{approved: map[string]int64{}, mux: http.NewServeMux(), roots: map[string]*os.Root{}, stop: make(chan struct{}), gates: make(chan struct{}, 4)}
	defer func() {
		if e := recover(); e != nil {
			err = fmt.Errorf("startup: %v", e)
		}
		if err != nil {
			s.Close()
		}
	}()
	s.Config = environment()
	u := url.URL{Scheme: "file", Path: filepath.Join(s.Config.Data, "lunaris.db")}
	var e error
	s.db, e = sql.Open("sqlite", u.String()+"?_pragma=busy_timeout(10000)&_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)")
	check(e)
	s.db.SetMaxOpenConns(8)
	run(s.db, schema)
	s.loadSettings()
	// Links created before guest permissions only allowed downloads.
	run(s.db, "INSERT OR IGNORE INTO share_permissions(share,rights) SELECT id,? FROM shares", guestGet)
	// Guest uploads are single requests. Interrupted bodies cannot be resumed.
	run(s.db, "UPDATE uploads SET state='abandoned' WHERE state='guest'")
	// Retire personal styling on upgrade. Keep the account's colour mode and transfer settings.
	run(s.db, "DELETE FROM preferences WHERE kind='appearance'")
	s.importOwnership()
	s.settingsRoutes()
	s.authRoutes()
	s.preferenceRoutes()
	s.adminRoutes()
	s.fileRoutes()
	s.linkRoutes()
	s.transferRoutes()
	s.mux.Handle("/api/", http.NotFoundHandler())
	s.mux.Handle("GET /settings/appearance", http.RedirectHandler("/settings/account", http.StatusFound))
	// Only known workspace routes serve the SPA. Admin data stays behind the authenticated API.
	for _, path := range []string{"/{$}", "/item/{id}", "/drive/{id}", "/s/{token}", "/download/{id}", "/settings", "/settings/account", "/settings/sharing", "/settings/transfers", "/settings/shortcuts", "/transfers", "/admin", "/admin/users", "/admin/groups", "/admin/volumes", "/admin/settings"} {
		s.mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/download/") && s.current(r).ID != "" {
				http.Redirect(w, r, "/api/v1/downloads/"+url.PathEscape(r.PathValue("id")), http.StatusFound)
				return
			}
			s.allowProfilePicture(w, r)
			serveApp(w, ui, s.settings.Load().Appearance)
		})
	}
	s.mux.Handle("/", http.FileServerFS(ui))
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		for {
			s.sweep()
			select {
			case <-s.stop:
				return
			case <-time.After(time.Minute):
			}
		}
	}()
	return s, nil
}
func (s *Server) Close() {
	close(s.stop)
	s.wg.Wait()
	for _, r := range s.roots {
		r.Close()
	}
	if s.db != nil {
		s.db.Close()
	}
}
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Cache-Control", "private, no-store")
	if strings.HasPrefix(r.URL.Path, "/s/") || strings.HasPrefix(r.URL.Path, "/api/v1/public/") {
		h.Set("X-Robots-Tag", "noindex, nofollow")
	}
	defer func() {
		if e := recover(); e != nil {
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
				case errors.Is(v, fs.ErrExist), strings.Contains(v.Error(), "UNIQUE constraint"):
					f = fault{409, "Name already in use"}
				case strings.Contains(v.Error(), "FOREIGN KEY constraint"):
					f = fault{409, "Record is still in use"}
				default:
					log.Println("request:", v)
				}
			default:
				log.Println("unexpected error:", v)
			}
			if r.Method == "GET" && strings.Contains(r.Header.Get("Accept"), "text/html") &&
				(strings.HasPrefix(r.URL.Path, "/api/v1/downloads/") ||
					(strings.HasPrefix(r.URL.Path, "/api/v1/public/") && strings.HasSuffix(r.URL.Path, "/download"))) {
				href, label := "/", "Back to Files"
				if token := r.PathValue("token"); token != "" {
					href, label = "/s/"+url.PathEscape(token), "Back to shared files"
				}
				h.Del("Content-Disposition")
				h.Del("Content-Length")
				h.Set("Content-Type", "text/html; charset=utf-8")
				w.WriteHeader(f.Code)
				fmt.Fprintf(w, `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Download unavailable</title><style>html{color-scheme:light dark}body{font:1rem/1.6 system-ui;margin:16vh auto;padding:1.5rem;max-width:32rem}h1{letter-spacing:-.03em}a{color:light-dark(#404bd3,#aab5ff)}</style>
<main><h1>Download unavailable</h1><p>Try again or ask the sender for an updated link.</p><a href="%s">%s</a></main></html>`, html.EscapeString(href), label)
				return
			}
			h.Set("Content-Type", "application/json")
			w.WriteHeader(f.Code)
			respond(w, object{"error": f.Message})
		}
	}()
	if r.Method != "GET" && r.Method != "HEAD" {
		require(r.Header.Get("X-Lunaris") == "1" && r.Header.Get("Sec-Fetch-Site") != "cross-site", 403, "Invalid origin")
		if o := r.Header.Get("Origin"); o != "" {
			require(o == s.Config.URL, 403, "Origin does not match LUNARIS_PUBLIC_URL")
		}
	}
	if r.Method == "POST" {
		_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(2 * time.Minute))
		defer http.NewResponseController(w).SetReadDeadline(time.Time{})
	}
	s.mux.ServeHTTP(w, r)
}

type endpoint func(http.ResponseWriter, *http.Request, user)

func (s *Server) route(pattern string, fn endpoint) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		u := s.current(r)
		require(u.ID != "", 401, "Sign in required")
		fn(w, r, u)
	})
}

// Pin directory handles through streaming and integrity checks. Settings writes
// and authentication remain independent of long-running storage requests.
func (s *Server) storageRoute(pattern string, fn endpoint) {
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
