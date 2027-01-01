package server

import (
	"io/fs"
	"net/http"
	"net/url"
	"strings"
)

// A tagged If list applies to its own resource, which can differ from the
// request URI (for example the destination of a MOVE). Never treat a token
// found by substring search, or a negated token, as authority to write.
type davRequest struct {
	header    http.Header
	lists     []davList
	overwrite bool
}

type davList struct {
	name  string
	terms []davTerm
}

type davTerm struct {
	not, etag bool
	value     string
}

func davResource(r *http.Request, raw string) string {
	u, err := url.Parse(raw)
	require(err == nil && u.User == nil && u.Fragment == "" && u.RawQuery == "" && !u.ForceQuery &&
		(u.Host == "" && u.Scheme == "" || strings.EqualFold(u.Host, r.Host) && (u.Scheme == "https" || u.Scheme == "http")),
		400, "Choose a resource on this server")
	return davName(u.Path)
}

func parseDAVRequest(r *http.Request, name string) *davRequest {
	d := &davRequest{header: r.Header}
	if r.Method == "MOVE" {
		// macOS WebDAVFS saves via rename and relies on the RFC 4918
		// default. Keep other existing clients' create-only behavior
		// unless they explicitly request replacement.
		values := r.Header.Values("Overwrite")
		if len(values) == 0 {
			d.overwrite = strings.HasPrefix(r.UserAgent(), "WebDAVFS/")
		} else {
			require(len(values) == 1 && (values[0] == "T" || values[0] == "F"), 400, "Invalid Overwrite header")
			d.overwrite = values[0] == "T"
		}
	}
	values := r.Header.Values("If")
	if len(values) == 0 {
		return d
	}
	const invalid = "Invalid WebDAV If header"
	s := strings.TrimSpace(values[0])
	require(len(values) == 1 && len(s) > 0 && len(s) <= 16384, 400, invalid)
	take := func(prefix string) bool {
		if !strings.HasPrefix(s, prefix) {
			return false
		}
		s = strings.TrimLeft(s[len(prefix):], " \t")
		return true
	}
	bracket := func(end string) string {
		value, rest, ok := strings.Cut(s, end)
		require(ok && value != "", 400, invalid)
		s = strings.TrimLeft(rest, " \t")
		return value
	}
	tagged := strings.HasPrefix(s, "<")
	for s != "" {
		if tagged {
			require(take("<"), 400, invalid)
			name = davResource(r, bracket(">"))
		}
		require(strings.HasPrefix(s, "("), 400, invalid)
		for take("(") {
			list := davList{name: name}
			for !take(")") {
				term := davTerm{not: take("Not")}
				if take("[") {
					term.etag = true
					term.value = bracket("]")
					tag := strings.TrimPrefix(term.value, "W/")
					require(len(tag) >= 2 && tag[0] == '"' && tag[len(tag)-1] == '"', 400, invalid)
				} else {
					require(take("<"), 400, invalid)
					term.value = bracket(">")
				}
				list.terms = append(list.terms, term)
			}
			require(len(list.terms) > 0 && len(d.lists) < 64, 400, invalid)
			d.lists = append(d.lists, list)
		}
		require(tagged || s == "", 400, invalid)
	}
	return d
}

// Evaluate alternatives against live state under Server.mu. Only a matching
// positive token from the device that obtained the lock authorizes a change.
func (d *davRequest) evaluate(locks davLocks, u user, v volume, p string, st fs.FileInfo) map[string]bool {
	if d == nil || len(d.lists) == 0 {
		return nil
	}
	accepted := make(map[string]bool)
	satisfied := false
	for _, list := range d.lists {
		vid, other := mountPath(list.name)
		require(vid == v.ID, 412, "Condition is outside this drive")
		info := st
		if other != p {
			v.required = List
			info = v.inspect(other, true)
		}
		lock := locks[davKey(vid, other)]
		matches, submitted := true, false
		for _, term := range list.terms {
			var match bool
			if term.etag {
				match = info != nil && !info.IsDir() && term.value == `"`+digest(stamp(info))+`"`
			} else {
				match = lock.token == term.value && lock.device == u.device.id
				submitted = submitted || match && !term.not
			}
			if match == term.not {
				matches = false
				break
			}
		}
		if matches {
			satisfied = true
			if submitted {
				accepted[lock.token] = true
			}
		}
	}
	require(satisfied, 412, "WebDAV condition failed")
	return accepted
}
