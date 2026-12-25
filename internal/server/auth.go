package server

import (
	"context"
	"database/sql"
	"net"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/crypto/bcrypt"
	"golang.org/x/oauth2"
)

type user struct {
	ID, Name                 string
	Username, Email, Picture string
	Admin                    bool
	OIDC                     bool
	home                     *volume
}

func password(p string) string {
	require(len(p) >= 12 && len(p) <= 72, 400, "Password must contain 12–72 bytes")
	hash, err := bcrypt.GenerateFromPassword([]byte(p), 12)
	check(err)
	return string(hash)
}
func (s *Server) cookie(w http.ResponseWriter, name, val string, seconds int) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: val, Path: "/", HttpOnly: true, Secure: strings.HasPrefix(s.Config.URL, "https://"), SameSite: http.SameSiteLaxMode, MaxAge: seconds})
}
func session(r *http.Request) string {
	c, e := r.Cookie("lunaris")
	if e != nil {
		return ""
	}
	return digest(c.Value)
}
func (s *Server) current(r *http.Request) (u user) {
	if s.settings.Load().Revision == 0 {
		return
	}
	err := s.db.QueryRow(`SELECT u.id,u.name,u.admin,u.subject IS NOT NULL FROM users u JOIN sessions s ON u.id=s.uid
 WHERE s.id=? AND expires>? AND disabled=0 AND (?=0 OR subject IS NOT NULL)`, session(r), now(), s.settings.Load().OIDC.Only).Scan(&u.ID, &u.Name, &u.Admin, &u.OIDC)
	if err != sql.ErrNoRows {
		check(err)
	}
	return
}
func (s *Server) issue(w http.ResponseWriter, r *http.Request, id string) {
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	s.provision(id)
	key := token()
	life := s.settings.Load().SessionHours * 3600
	run(s.db, "INSERT INTO sessions VALUES(?,?,?,?)", digest(key), id, r.UserAgent(), now()+int64(life))
	s.cookie(w, "lunaris", key, life)
}
func (s *Server) passwordGate(r *http.Request, purpose string) func() {
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	key := struct {
		IP     string
		Window int64
	}{purpose + ":" + ip, now() / 60}
	attempts, _ := s.attempts.LoadOrStore(key, new(atomic.Int32))
	require(attempts.(*atomic.Int32).Add(1) <= 20, 429, "Too many attempts. Try again in a minute.")
	select {
	case s.gates <- struct{}{}:
		return func() { <-s.gates }
	default:
		fail(429, "Try again shortly")
	}
	return nil
}

var linkDestination = regexp.MustCompile(`^/(item|drive|download)/[a-zA-Z0-9_-]{1,128}$`)

func (s *Server) authRoutes() {
	s.mux.HandleFunc("GET /api/v1/me", func(w http.ResponseWriter, r *http.Request) {
		u := s.current(r)
		s.accountProfile(&u)
		c := s.settings.Load()
		result := object{"user": u, "setup": c.Revision == 0, "revision": c.Revision, "oidc": c.OIDC.Issuer != "", "providerName": c.OIDC.Name, "only": c.OIDC.Only, "redirect": c.OIDC.Redirect, "appearance": c.Appearance}
		if c.Revision == 0 {
			result["callback"] = s.Config.URL + "/api/v1/oidc/callback"
			result["hasVolumes"] = len(s.rows("SELECT 1 FROM volumes LIMIT 1")) != 0
			result["hasAdmin"] = s.hasLocalAdmin()
		}
		if u.ID != "" {
			s.rootsMu.RLock()
			defer s.rootsMu.RUnlock()
			s.provision(u.ID)
			limit := s.storageLimit(u.ID)
			u.home = s.openHome(u.ID)
			if u.home != nil {
				defer u.home.Root.Close()
				u.home.Quota = limit
			}
			result["preferences"] = s.preferences(u.ID)
			result["storageLimit"] = limit
			result["volumes"] = s.profileVolumes(u)
			result["archiveName"] = c.Appearance.archiveName()
		}
		respond(w, result)
	})
	dummy := password(token())
	s.mux.HandleFunc("POST /api/v1/login", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Name, Password string }
		decode(r, &in)
		s.authMu.RLock()
		defer s.authMu.RUnlock()
		require(s.settings.Load().Revision > 0 && !s.settings.Load().OIDC.Only, 403, "Local login disabled")
		defer s.passwordGate(r, "login")()
		var id string
		hash := dummy
		err := s.db.QueryRow("SELECT id,password FROM users WHERE lower(name)=lower(?) AND subject IS NULL AND disabled=0", in.Name).Scan(&id, &hash)
		require(bcrypt.CompareHashAndPassword([]byte(hash), []byte(in.Password)) == nil && err == nil && len(in.Password) <= 72, 401, "Incorrect username or password")
		s.issue(w, r, id)
		respond(w, true)
	})
	s.mux.HandleFunc("POST /api/v1/logout", func(w http.ResponseWriter, r *http.Request) {
		run(s.db, "DELETE FROM sessions WHERE id=?", session(r))
		s.cookie(w, "lunaris", "", -1)
		respond(w, true)
	})
	s.route("GET /api/v1/sessions", func(w http.ResponseWriter, r *http.Request, u user) {
		respond(w, s.rows("SELECT id,agent,expires,id=? AS current FROM sessions WHERE uid=? AND expires>? ORDER BY expires DESC", session(r), u.ID, now()))
	})
	s.route("DELETE /api/v1/sessions/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		run(s.db, "DELETE FROM sessions WHERE uid=? AND id=?", u.ID, r.PathValue("id"))
		respond(w, true)
	})
	s.route("POST /api/v1/password", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct{ Current, Password string }
		decode(r, &in)
		var old string
		check(s.db.QueryRow("SELECT password FROM users WHERE id=? AND subject IS NULL", u.ID).Scan(&old))
		require(bcrypt.CompareHashAndPassword([]byte(old), []byte(in.Current)) == nil, 403, "Incorrect password")
		next := password(in.Password)
		s.tx(func(t *sql.Tx) {
			run(t, "UPDATE users SET password=? WHERE id=?", next, u.ID)
			run(t, "DELETE FROM sessions WHERE uid=? AND id<>?", u.ID, session(r))
		})
		respond(w, true)
	})
	serve := func(w http.ResponseWriter, r *http.Request) {
		// Lazily rediscover after a restart so an offline provider cannot prevent boot.
		func() {
			s.authMu.Lock()
			defer s.authMu.Unlock()
			if s.provider == nil {
				s.provider = s.oidcHandler(s.settings.Load().OIDC)
			}
		}()
		s.authMu.RLock()
		defer s.authMu.RUnlock()
		require(s.provider != nil, 404, "OIDC is disabled")
		s.provider.ServeHTTP(w, r)
	}
	s.mux.HandleFunc("GET /api/v1/oidc", serve)
	s.oidcTestRoutes(serve)
}

type identityProvider struct {
	oidc     *oidc.Provider
	config   oauth2.Config
	verifier *oidc.IDTokenVerifier
}

func (s *Server) discover(o Identity) identityProvider {
	discovery, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	p, err := oidc.NewProvider(discovery, o.Issuer)
	require(err == nil, 400, "OIDC discovery failed. Check the issuer URL and its TLS certificate.")
	cfg := oauth2.Config{ClientID: o.Client, ClientSecret: o.Secret, Endpoint: p.Endpoint(), RedirectURL: s.Config.URL + "/api/v1/oidc/callback", Scopes: o.Scopes}
	verify := p.Verifier(&oidc.Config{ClientID: o.Client})
	return identityProvider{p, cfg, verify}
}

// Both login and the administrator's dry run check the same signed claims,
// nonce, PKCE exchange and subject before evaluating group membership.
func (p identityProvider) identify(ctx context.Context, o Identity, code, verifier, nonce string) (string, object, []string) {
	tok, err := p.config.Exchange(ctx, code, oauth2.VerifierOption(verifier))
	require(err == nil, 403, "Identity exchange failed")
	raw, _ := tok.Extra("id_token").(string)
	id, err := p.verifier.Verify(ctx, raw)
	require(err == nil && id.Nonce == nonce && id.Subject != "", 403, "Invalid identity token")
	var claims object
	check(id.Claims(&claims))
	// Keep signed claims authoritative. UserInfo may supply profile
	// fields even when the ID token already carries the group claim.
	_, hasGroups := claims[o.Claim]
	if !hasGroups || claimText(claims, "name") == "" || claimText(claims, "picture") == "" || claimText(claims, "email") == "" || claimText(claims, "preferred_username") == "" {
		info, e := p.oidc.UserInfo(ctx, oauth2.StaticTokenSource(tok))
		if e == nil && info.Subject == id.Subject {
			var extra object
			if info.Claims(&extra) == nil {
				if !hasGroups {
					claims[o.Claim] = extra[o.Claim]
				}
				for _, k := range []string{"preferred_name", "name", "given_name", "family_name", "nickname", "preferred_username", "email", "picture"} {
					if k != o.Claim && claimText(claims, k) == "" {
						claims[k] = extra[k]
					}
				}
			}
		}
	}
	groups := []string{}
	if gs, ok := claims[o.Claim].([]any); ok {
		for _, v := range gs {
			if g, ok := v.(string); ok && g != "" {
				groups = append(groups, g)
			}
		}
	}
	return id.Subject, claims, groups
}

func (s *Server) oidcHandler(o Identity) http.Handler {
	if o.Issuer == "" {
		return nil
	}
	mux := http.NewServeMux()
	provider := s.discover(o)
	mux.HandleFunc("GET /api/v1/oidc", func(w http.ResponseWriter, r *http.Request) {
		state, nonce, verifier := token(), token(), oauth2.GenerateVerifier()
		run(s.db, "INSERT INTO flows VALUES(?,?,?,?)", digest(state), nonce, verifier, now()+600)
		s.cookie(w, "flow", state, 600)
		dest := r.URL.Query().Get("return")
		if !linkDestination.MatchString(dest) {
			dest = "/"
		}
		s.cookie(w, "flow_destination", dest, 600)
		http.Redirect(w, r, provider.config.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), 302)
	})
	mux.HandleFunc("GET /api/v1/oidc/callback", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		c, err := r.Cookie("flow")
		require(err == nil && c.Value == r.URL.Query().Get("state"), 403, "Invalid login state")
		s.cookie(w, "flow", "", -1)
		var nonce, verifier string
		check(s.db.QueryRow("DELETE FROM flows WHERE id=? AND expires>? RETURNING nonce,verifier", digest(c.Value), now()).Scan(&nonce, &verifier))
		sub, claims, groups := provider.identify(ctx, o, r.URL.Query().Get("code"), verifier, nonce)
		profile := readProfile(sub, claims)
		if origin := pictureOrigin(profile.Picture); strings.HasPrefix(origin, "http:") && origin != pictureOrigin(o.Issuer) {
			profile.Picture = ""
		}
		uid := s.syncIdentity(sub, profile, groups)
		s.issue(w, r, uid)
		dest := "/"
		if c, err := r.Cookie("flow_destination"); err == nil && linkDestination.MatchString(c.Value) {
			dest = c.Value
		}
		s.cookie(w, "flow_destination", "", -1)
		http.Redirect(w, r, dest, 303)
	})
	return mux
}

func matchedGroups(policy, groups []string) []string {
	var matches []string
	for _, group := range policy {
		if slices.Contains(groups, group) {
			matches = append(matches, group)
		}
	}
	return matches
}

func (s *Server) syncIdentity(sub string, profile oidcProfile, gs []string) string {
	o := s.settings.Load().OIDC
	subject := o.Issuer + "\x00" + sub
	allowed := len(o.Allowed) == 0 || len(matchedGroups(o.Allowed, gs)) > 0
	var uid string
	var disabled bool
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tx(func(t *sql.Tx) {
		if !allowed {
			run(t, "DELETE FROM sessions WHERE uid IN (SELECT id FROM users WHERE subject=?)", subject)
			return
		}
		check(t.QueryRow(`INSERT INTO users(id,name,subject,admin) VALUES(?,?,?,?)
  ON CONFLICT(subject) DO UPDATE SET name=excluded.name,admin=excluded.admin RETURNING id,disabled`, token(), profile.Name, subject, len(matchedGroups(o.Admin, gs)) > 0).Scan(&uid, &disabled))
		run(t, "INSERT OR REPLACE INTO oidc_profiles(uid,username,email,picture) VALUES(?,?,?,?)", uid, profile.Username, profile.Email, profile.Picture)
		run(t, "DELETE FROM members WHERE uid=? AND gid IN (SELECT id FROM groups WHERE source<>'')", uid)
		for _, g := range gs {
			run(t, "INSERT OR IGNORE INTO groups VALUES(?,?,?)", token(), g, o.Issuer)
			run(t, "INSERT OR IGNORE INTO members SELECT ?,id FROM groups WHERE name=? AND source=?", uid, g, o.Issuer)
		}
	})
	require(allowed && !disabled, 403, "Account is not allowed")
	return uid
}
