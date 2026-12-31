package server

import (
	"cmp"
	"database/sql"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
)

type oidcProfile struct {
	Name, Username, Email, Picture string
}

func claimText(claims object, key string) string {
	text, _ := claims[key].(string)
	text = strings.TrimSpace(text)
	if len(text) > 4096 || strings.IndexFunc(text, unicode.IsControl) >= 0 {
		return ""
	}
	return text
}

// The browser loads profile photos directly. Email has a narrower allowlist.
var pictureHost = regexp.MustCompile(`^[a-zA-Z0-9.-]+(:[0-9]+)?$`)

func pictureOrigin(raw string) string {
	u, e := url.Parse(raw)
	if e != nil || u.User != nil || !pictureHost.MatchString(u.Host) {
		return ""
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1")) {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func readProfile(sub string, claims object) oidcProfile {
	value := func(k string) string { return claimText(claims, k) }
	username, email := value("preferred_username"), value("email")
	if claims["email_verified"] == false || !emailAddress(email) {
		email = ""
	}
	full := strings.TrimSpace(value("given_name") + " " + value("family_name"))
	name := cmp.Or(value("preferred_name"), value("name"), full, value("nickname"), username, email, sub)
	picture := value("picture")
	if pictureOrigin(picture) == "" {
		picture = ""
	}
	return oidcProfile{name, username, email, picture}
}

func (s *Server) accountProfile(u *user) {
	if !u.OIDC {
		err := s.db.QueryRow("SELECT email FROM local_emails WHERE uid=?", u.ID).Scan(&u.Email)
		if err != sql.ErrNoRows {
			check(err)
		}
		return
	}
	err := s.db.QueryRow("SELECT username,email,picture FROM oidc_profiles WHERE uid=?", u.ID).Scan(&u.Username, &u.Email, &u.Picture)
	if err != sql.ErrNoRows {
		check(err)
	}
}

// Another member's picture claim must never add a new host to the viewer's
// image policy. Trust the configured issuer and the viewer's own photo host.
func (s *Server) pictureOrigins(u user) []string {
	if u.ID == "" {
		return nil
	}
	if u.OIDC {
		s.accountProfile(&u)
	}
	var origins []string
	own := pictureOrigin(u.Picture)
	if own != "" {
		origins = append(origins, own)
	}
	if issuer := pictureOrigin(s.settings.Load().OIDC.Issuer); issuer != "" && issuer != own {
		origins = append(origins, issuer)
	}
	return origins
}

func (s *Server) filterPictures(r *http.Request, u user, people []object) {
	var origins []string
	if r.URL.Query().Get("pictures") == "1" {
		origins = s.pictureOrigins(u)
	}
	for _, person := range people {
		picture, _ := person["picture"].(string)
		if len(origins) == 0 || picture == "" || !slices.Contains(origins, pictureOrigin(picture)) {
			delete(person, "picture")
		}
	}
}

func (s *Server) allowProfilePicture(w http.ResponseWriter, u user) {
	if origins := s.pictureOrigins(u); len(origins) > 0 {
		h := w.Header()
		h.Set("Content-Security-Policy", strings.Replace(h.Get("Content-Security-Policy"), "img-src 'self'", "img-src 'self' "+strings.Join(origins, " "), 1))
	}
}
