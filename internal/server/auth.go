package server

import (
	"context"
	"database/sql"
	"fmt"
	"net"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"time"
	"unicode"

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
	device                   *deviceGrant
}

const maxPasswordBytes = 72

type PasswordPolicies struct {
	Accounts, SharedLinks PasswordPolicy
}

type PasswordPolicy struct {
	MinBytes                            int
	Uppercase, Lowercase, Digit, Symbol bool
}

func (policies PasswordPolicies) validate() {
	require(policies.Accounts.MinBytes >= 8 && policies.Accounts.MinBytes <= maxPasswordBytes, 400, "Minimum account password length must be 8–72 bytes")
	require(policies.SharedLinks.MinBytes >= 8 && policies.SharedLinks.MinBytes <= maxPasswordBytes, 400, "Minimum shared link password length must be 8–72 bytes")
}

func (policy PasswordPolicy) hash(p string) string {
	require(len(p) >= policy.MinBytes, 400, fmt.Sprintf("Password must contain at least %d bytes", policy.MinBytes))
	require(len(p) <= maxPasswordBytes, 400, "Password must contain at most 72 bytes")
	require(!policy.Uppercase || strings.IndexFunc(p, unicode.IsUpper) >= 0, 400, "Include an uppercase letter")
	require(!policy.Lowercase || strings.IndexFunc(p, unicode.IsLower) >= 0, 400, "Include a lowercase letter")
	require(!policy.Digit || strings.IndexFunc(p, unicode.IsDigit) >= 0, 400, "Include a digit")
	require(!policy.Symbol || strings.IndexFunc(p, func(r rune) bool { return unicode.IsPunct(r) || unicode.IsSymbol(r) }) >= 0, 400, "Include a symbol or punctuation mark")
	return password(p)
}

var passwordCost = 12

func password(p string) string {
	hash, err := bcrypt.GenerateFromPassword([]byte(p), passwordCost)
	check(err)
	return string(hash)
}
func setCookie(w http.ResponseWriter, r *http.Request, name, val string, seconds int) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: val, Path: "/", HttpOnly: true, Secure: secureOrigin(r), SameSite: http.SameSiteLaxMode, MaxAge: seconds})
}

// Authentication cookies must identify one browser credential. Different
// names (including an unlocked share and a workspace session) can coexist.
func cookieValue(r *http.Request, name string) string {
	cookies := r.CookiesNamed(name)
	if len(cookies) != 1 {
		return ""
	}
	return cookies[0].Value
}

func session(r *http.Request) string {
	if key := cookieValue(r, "lunaris"); key != "" {
		return digest(key)
	}
	return ""
}

func (s *Server) current(r *http.Request) (u user) {
	if s.settings.Load().Revision == 0 {
		return
	}
	if auth := r.Header.Get("Authorization"); auth != "" {
		if !strings.HasPrefix(auth, "Bearer ") || !deviceEndpoint(r) {
			return
		}
		return s.deviceUser(strings.TrimPrefix(auth, "Bearer "))
	}
	key := session(r)
	if key == "" {
		return
	}
	scanOptional(s.db.QueryRow(`SELECT u.id,u.name,u.admin,u.subject IS NOT NULL FROM users u JOIN sessions s ON u.id=s.uid
 WHERE s.id=? AND expires>? AND disabled=0 AND (?=0 OR subject IS NOT NULL)`, key, now(), s.settings.Load().OIDC.Only), &u.ID, &u.Name, &u.Admin, &u.OIDC)
	return
}

// Refresh session and device permissions while keeping the request's pinned home.
func (s *Server) revalidate(r *http.Request, previous user) user {
	current := s.current(r)
	require(current.ID == previous.ID, 401, "Session expired")
	current.home = previous.home
	return current
}

// OIDC sign-in has already verified the identity and group policy.
func (s *Server) issue(w http.ResponseWriter, r *http.Request, id string) {
	s.issueSession(w, r, id, "")
}

func (s *Server) issueSession(w http.ResponseWriter, r *http.Request, id, localHash string) {
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	s.provision(id)
	key := token()
	life := s.settings.Load().SessionHours * 3600
	// Bind the write to the account and credential that were verified
	// before provisioning. Password hashing stays outside the write lock.
	res := run(s.db, `INSERT INTO sessions(id,uid,agent,expires)
 SELECT ?,id,?,? FROM users WHERE id=? AND disabled=0 AND
 ((subject IS NOT NULL AND ?5='') OR (subject IS NULL AND ?5<>'' AND password=?5))`,
		digest(key), r.UserAgent(), now()+int64(life), id, localHash)
	require(rowsAffected(res) == 1, 401, "Sign in again")
	setCookie(w, r, "lunaris", key, life)
	s.audit(id, "Sign in", "")
}

// Only a single, explicitly trusted hop can supply the password limiter's
// client IP. Ambiguous chains fall back to the shared peer budget.
func (c Config) passwordPeer(r *http.Request) string {
	peer, trusted := c.peer(r)
	if trusted {
		if values := r.Header.Values("X-Forwarded-For"); len(values) == 1 {
			if ip := net.ParseIP(strings.TrimSpace(values[0])); ip != nil {
				return ip.String()
			}
		}
	}
	return peer
}

func (s *Server) passwordGate(r *http.Request, purpose string) func() {
	key := struct {
		IP     string
		Window int64
	}{purpose + ":" + s.Config.passwordPeer(r), now() / 60}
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

var linkDestination = regexp.MustCompile(`^/((item|drive|download|shared)/[a-zA-Z0-9_-]{1,128}|shared)$`)

func (s *Server) authRoutes() {
	commit := buildCommit()
	s.entryRoute("GET /api/v1/me", func(w http.ResponseWriter, r *http.Request) {
		u := s.current(r)
		s.accountProfile(&u)
		c := s.settings.Load()
		result := object{"user": u, "setup": c.Revision == 0, "revision": c.Revision, "oidc": c.OIDC.Issuer != "", "providerName": c.OIDC.Name, "only": c.OIDC.Only, "redirect": c.OIDC.Redirect, "appearance": c.Appearance, "uploadRetries": c.UploadRetries}
		result["uploadConcurrency"] = c.UploadConcurrency
		if commit != "" {
			result["buildCommit"] = commit
		}
		if c.Revision == 0 || u.ID != "" {
			result["passwordPolicies"] = c.PasswordPolicies
		}
		if c.Revision == 0 {
			result["callback"] = callbackURL(r)
			result["hasVolumes"] = s.exists("SELECT 1 FROM volumes LIMIT 1")
			result["hasHomes"] = s.exists("SELECT 1 FROM homes LIMIT 1")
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
			result["bandwidth"] = s.bandwidthCap(u.ID)
			result["browsing"] = c.Browsing
			result["storageLimit"] = limit
			result["volumes"] = s.profileVolumes(u)
			result["protocols"] = s.protocolInfo()
			result["hasSharedItems"] = u.device == nil && s.exists("SELECT 1 FROM direct_shares WHERE recipient=? LIMIT 1", u.ID)
			result["archiveName"] = c.Appearance.archiveName()
		}
		respond(w, result)
	})
	dummy := password(token())
	s.entryRoute("POST /api/v1/login", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Name, Password string }
		decode(r, &in)
		s.authMu.RLock()
		defer s.authMu.RUnlock()
		require(s.settings.Load().Revision > 0 && !s.settings.Load().OIDC.Only, 403, "Local login disabled")
		defer s.passwordGate(r, "login")()
		var id string
		hash := dummy
		err := s.db.QueryRow("SELECT id,password FROM users WHERE lower(name)=lower(?) AND subject IS NULL AND disabled=0", in.Name).Scan(&id, &hash)
		if bcrypt.CompareHashAndPassword([]byte(hash), []byte(in.Password)) != nil || err != nil || len(in.Password) > maxPasswordBytes {
			if id != "" {
				s.audit(id, "Failed sign-in", "")
			} else {
				s.audit("", "Failed sign-in", "")
			}
			fail(401, "Incorrect username or password")
		}
		s.issueSession(w, r, id, hash)
		respond(w, true)
	})
	s.entryRoute("POST /api/v1/logout", func(w http.ResponseWriter, r *http.Request) {
		if actor := s.current(r); actor.ID != "" {
			s.audit(actor.ID, "Sign out", "")
		}
		run(s.db, "DELETE FROM sessions WHERE id=?", session(r))
		setCookie(w, r, "lunaris", "", -1)
		respond(w, true)
	})
	s.route("GET /api/v1/sessions", func(w http.ResponseWriter, r *http.Request, u user) {
		respond(w, s.rows("SELECT id,agent,expires,id=? AS current FROM sessions WHERE uid=? AND expires>? ORDER BY expires DESC", session(r), u.ID, now()))
	})
	s.route("DELETE /api/v1/sessions/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		run(s.db, "DELETE FROM sessions WHERE uid=? AND id=?", u.ID, r.PathValue("id"))
		s.audit(u.ID, "End session", "")
		respond(w, true)
	})
	s.route("POST /api/v1/password", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct{ Current, Password string }
		decode(r, &in)
		defer s.passwordGate(r, "change password")()
		var old string
		check(s.db.QueryRow("SELECT password FROM users WHERE id=? AND subject IS NULL", u.ID).Scan(&old))
		require(len(in.Current) <= maxPasswordBytes && bcrypt.CompareHashAndPassword([]byte(old), []byte(in.Current)) == nil, 403, "Incorrect password")
		next := s.settings.Load().PasswordPolicies.Accounts.hash(in.Password)
		s.replacePassword(u.ID, session(r), old, next)
		s.audit(u.ID, "Change password", "")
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
	s.entryRoute("GET /api/v1/oidc", serve)
	s.oidcTestRoutes(serve)
}

// Commit only while the verified password and this browser session
// are still current. A stale change must never revoke newer credentials.
func (s *Server) replacePassword(id, key, old, next string) {
	s.tx(func(t *sql.Tx) {
		res := run(t, `UPDATE users SET password=?
 WHERE id=? AND subject IS NULL AND disabled=0 AND password=?
 AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND uid=users.id AND expires>?)`, next, id, old, key, now())
		require(rowsAffected(res) == 1, 401, "Sign in again")
		run(t, "DELETE FROM sessions WHERE uid=? AND id<>?", id, key)
		run(t, "DELETE FROM app_passwords WHERE uid=?", id)
	})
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
	cfg := oauth2.Config{ClientID: o.Client, ClientSecret: o.Secret, Endpoint: p.Endpoint(), Scopes: o.Scopes}
	verify := p.Verifier(&oidc.Config{ClientID: o.Client})
	return identityProvider{p, cfg, verify}
}

// Discovery is shared across domains. Give each flow its own redirect URL
// without changing the cached provider used by concurrent requests.
func (p identityProvider) forRequest(r *http.Request) identityProvider {
	p.config.RedirectURL = callbackURL(r)
	return p
}

// Bind the single-use state to the exact origin, including nonstandard
// ports, even when the browser sends the same cookies to both ports.
func flowKey(r *http.Request, state string) string {
	return digest(callbackURL(r) + "\x00" + state)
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
				if claimText(claims, "email") == "" {
					claims["email_verified"] = extra["email_verified"]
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
		run(s.db, "INSERT INTO flows VALUES(?,?,?,?)", flowKey(r, state), nonce, verifier, now()+600)
		setCookie(w, r, "flow", state, 600)
		dest := r.URL.Query().Get("return")
		if !linkDestination.MatchString(dest) {
			dest = "/"
		}
		setCookie(w, r, "flow_destination", dest, 600)
		client := provider.forRequest(r)
		http.Redirect(w, r, client.config.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), http.StatusFound)
	})
	mux.HandleFunc("GET /api/v1/oidc/callback", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		state := cookieValue(r, "flow")
		require(state != "" && state == r.URL.Query().Get("state"), 403, "Invalid login state")
		var nonce, verifier string
		err := s.db.QueryRow("DELETE FROM flows WHERE id=? AND expires>? RETURNING nonce,verifier", flowKey(r, state), now()).Scan(&nonce, &verifier)
		require(err != sql.ErrNoRows, 403, "Invalid login state")
		check(err)
		setCookie(w, r, "flow", "", -1)
		sub, claims, groups := provider.forRequest(r).identify(ctx, o, r.URL.Query().Get("code"), verifier, nonce)
		profile := readProfile(sub, claims)
		if origin := pictureOrigin(profile.Picture); strings.HasPrefix(origin, "http:") && origin != pictureOrigin(o.Issuer) {
			profile.Picture = ""
		}
		uid := s.syncIdentity(sub, profile, groups)
		s.issue(w, r, uid)
		dest := "/"
		if target := cookieValue(r, "flow_destination"); linkDestination.MatchString(target) {
			dest = target
		}
		setCookie(w, r, "flow_destination", "", -1)
		http.Redirect(w, r, dest, http.StatusSeeOther)
	})
	return mux
}

func matchedGroups(policy, groups []string) []string {
	if len(policy) == 0 || len(groups) == 0 {
		return nil
	}
	if len(policy) == 1 {
		if slices.Contains(groups, policy[0]) {
			return []string{policy[0]}
		}
		return nil
	}
	membership := stringSet(groups)
	// Sign-in previews preserve policy order, including duplicate entries.
	var matches []string
	for _, group := range policy {
		if membership[group] {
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
			run(t, "DELETE FROM app_passwords WHERE uid IN (SELECT id FROM users WHERE subject=?)", subject)
			return
		}
		check(t.QueryRow(`INSERT INTO users(id,name,subject,admin) VALUES(?,?,?,?)
  ON CONFLICT(subject) DO UPDATE SET name=excluded.name,admin=excluded.admin RETURNING id,disabled`, token(), profile.Name, subject, len(matchedGroups(o.Admin, gs)) > 0).Scan(&uid, &disabled))
		uniqueAddress(t, uid, profile.Email)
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
