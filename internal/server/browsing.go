package server

import (
	"net/http"
	"net/url"
	"slices"
	"strings"
	"unicode"
)

// Browsing defaults are starting values for the signed-in file browser.
// API clients and background jobs still request their own listing options.
type BrowseDefaults struct {
	Sort                          string
	Desc, HideRaw                 bool
	Flag, Colour, Tag, Extensions string
}

func (d *BrowseDefaults) validate() {
	d.Tag = strings.TrimSpace(d.Tag)
	d.Extensions = strings.TrimSpace(d.Extensions)
	require(slices.Contains([]string{"name", "modified", "captured", "size", "type"}, d.Sort), 400, "Invalid default sort field")
	require(validColour(d.Colour) && (validFlag(d.Flag) || d.Flag == "unflagged"), 400, "Invalid default photo filter")
	require(d.Tag == "" || validTag(d.Tag), 400, "Enter a tag of up to 80 characters")
	if d.Extensions != "" {
		parts := strings.Split(d.Extensions, ",")
		require(len(parts) <= 50, 400, "Enter at most 50 extensions")
		for _, part := range parts {
			ext := strings.TrimPrefix(strings.TrimSpace(part), ".")
			require(ext != "" && len(ext) <= 255 && !strings.ContainsAny(ext, "./\\") && strings.IndexFunc(ext, unicode.IsControl) < 0, 400, "Separate file extensions with commas, for example jpg, png")
		}
	}
}

// Leave tree navigation and non-browser consumers unfiltered. Both live
// and indexed listings need the same resolved ordering before paging.
func (s *Server) listingOptions(r *http.Request, q url.Values, u user, v volume, p string, advanced bool) *photoQuery {
	if q.Get("dirs") == "1" {
		return nil
	}
	if q.Get("defaults") != "1" {
		return s.photoQuery(q, u, v, p)
	}
	d := v.Browsing
	if d == nil {
		d = &s.settings.Load().Browsing
	}
	if !q.Has("sort") {
		q.Set("sort", d.Sort)
		if d.Desc && !q.Has("desc") {
			q.Set("desc", "1")
		}
		r.URL.RawQuery = q.Encode()
	}
	if !q.Has("hideRaw") && d.HideRaw {
		q.Set("hideRaw", "1")
	}
	f := s.photoQuery(q, u, v, p)
	// Explicit searches retain their own filters and recursive scope.
	if advanced || q.Get("q") != "" || f.filtered() {
		return f
	}
	f.folder = true
	if v.permits(p, List|Read) {
		f.flag, f.colour, f.tag = d.Flag, d.Colour, foldPath(d.Tag)
	}
	if d.Extensions != "" {
		f.extensions = make(map[string]bool)
		for _, part := range strings.Split(d.Extensions, ",") {
			ext := strings.TrimPrefix(strings.TrimSpace(part), ".")
			f.extensions["."+strings.ToLower(ext)] = true
		}
	}
	return f
}
