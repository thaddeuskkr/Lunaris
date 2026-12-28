package server

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Only accept an authority, never userinfo, a URL path, a forwarded host
// chain or an unbracketed IPv6 literal. Browsers send IDNs as ASCII.
var hostLabel = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$`)

func canonicalHost(authority, scheme string) string {
	u := url.URL{Host: authority}
	host, port := u.Hostname(), u.Port()
	if host == "" || strings.HasSuffix(authority, ":") {
		return ""
	}
	if strings.HasPrefix(authority, "[") {
		if !strings.Contains(host, ":") || net.ParseIP(host) == nil {
			return ""
		}
		host = "[" + host + "]"
	} else {
		if len(host) > 254 {
			return ""
		}
		for label := range strings.SplitSeq(strings.TrimSuffix(host, "."), ".") {
			if !hostLabel.MatchString(label) {
				return ""
			}
		}
	}
	if port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return ""
		}
		if !(scheme == "http" && n == 80 || scheme == "https" && n == 443) {
			host += ":" + strconv.Itoa(int(n))
		}
	}
	return strings.ToLower(host)
}

func publicOrigins(raw string) []url.URL {
	var origins []url.URL
	if raw == "" {
		return nil
	}
	for value := range strings.SplitSeq(raw, ",") {
		value = strings.TrimSuffix(strings.TrimSpace(value), "/")
		scheme, authority, _ := strings.Cut(value, "://")
		host := canonicalHost(authority, scheme)
		require((scheme == "https" || scheme == "http") && host != "", 400, "LUNARIS_PUBLIC_URL must contain HTTP(S) origins separated by commas")
		for _, other := range origins {
			require(other.Host != host, 400, "Use each host and port only once in LUNARIS_PUBLIC_URL")
		}
		origins = append(origins, url.URL{Scheme: scheme, Host: host})
	}
	return origins
}

// Trust the immediate transport, never X-Forwarded-For. WebDAV also has
// its own transport-only proxy policy, which must not extend to the UI.
func (s *Server) forwardedHTTPS(r *http.Request, dav bool) bool {
	values := r.Header.Values("X-Forwarded-Proto")
	if len(values) != 1 || values[0] != "https" {
		return false
	}
	peer, trusted := s.Config.peer(r)
	if peer == "" {
		return false
	}
	if trusted {
		return true
	}
	ip := net.ParseIP(peer)
	return dav && (peer == "unix" || ip.IsLoopback() || ip.Equal(s.protocols.proxy))
}

func (c Config) resolveOrigin(authority string, request url.URL) url.URL {
	switch len(c.origins) {
	case 0:
		// A trusted TLS terminator must route only its own sites. On plain
		// HTTP, keep arbitrary DNS names away from local installations.
		name := request.Hostname()
		require(request.Scheme == "https" || name == "localhost" || net.ParseIP(name) != nil || strings.EqualFold(name, c.Listen.Host),
			403, "Use a trusted HTTPS proxy or configure LUNARIS_PUBLIC_URL")
		return request
	case 1:
		// Preserve existing single-origin proxies that rewrite Host.
		return c.origins[0]
	}
	for _, origin := range c.origins {
		if origin.Host == canonicalHost(authority, origin.Scheme) {
			return origin
		}
	}
	fail(403, "Unknown public host")
	return url.URL{}
}

type originKey struct{}

func (s *Server) withOrigin(r *http.Request, dav bool) *http.Request {
	scheme := "http"
	if r.TLS != nil || s.forwardedHTTPS(r, dav) {
		scheme = "https"
	}
	request := url.URL{Scheme: scheme, Host: canonicalHost(r.Host, scheme)}
	require(request.Host != "", 400, "Invalid request host")
	public := s.Config.resolveOrigin(r.Host, request)
	if dav {
		// A configured HTTPS URL alone never permits a Basic challenge.
		peer, _ := s.Config.peer(r)
		local := net.ParseIP(peer).IsLoopback() && loopback(request.Hostname()) && loopback(public.Hostname())
		require(public.Scheme == scheme && (scheme == "https" || local), 403, "Use HTTPS for WebDAV")
	}
	return r.WithContext(context.WithValue(r.Context(), originKey{}, public.String()))
}

func publicOrigin(r *http.Request) string {
	return r.Context().Value(originKey{}).(string)
}

func secureOrigin(r *http.Request) bool {
	return strings.HasPrefix(publicOrigin(r), "https://")
}

func callbackURL(r *http.Request) string {
	return publicOrigin(r) + "/api/v1/oidc/callback"
}
