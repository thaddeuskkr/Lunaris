package server

import (
	"cmp"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"unicode"
)

// Browsing defaults are starting values for the signed-in file browser.
// API clients and background jobs still request their own listing options.
type BrowseDefaults struct {
	displayDefaults
	Sort                          string
	Desc, HideRaw                 bool
	Flag, Colour, Tag, Extensions string
}

// Store only explicit choices. A false boolean, zero columns or an empty
// filter overrides the corresponding value in the layer below it. Old drive
// snapshots already contain every field and keep their previous behaviour.
type browseOverrides struct {
	displayDefaults
	Sort       *string `json:",omitempty"`
	Desc       *bool   `json:",omitempty"`
	HideRaw    *bool   `json:",omitempty"`
	Flag       *string `json:",omitempty"`
	Colour     *string `json:",omitempty"`
	Tag        *string `json:",omitempty"`
	Extensions *string `json:",omitempty"`
}

type browsingPreferences struct {
	browseOverrides
	// Older clients replace the whole filter group, including with {}.
	Filters *folderFilters `json:",omitempty"`
}

type displayDefaults struct {
	ShowHidden       *bool `json:",omitempty"`
	ShowDescriptions *bool `json:",omitempty"`
	Grid             *bool `json:",omitempty"`
	Columns          *int  `json:",omitempty"`
	Density          *int  `json:",omitempty"`
}

func (p displayDefaults) over(d displayDefaults) displayDefaults {
	return displayDefaults{
		ShowHidden:       cmp.Or(p.ShowHidden, d.ShowHidden),
		ShowDescriptions: cmp.Or(p.ShowDescriptions, d.ShowDescriptions),
		Grid:             cmp.Or(p.Grid, d.Grid),
		Columns:          cmp.Or(p.Columns, d.Columns),
		Density:          cmp.Or(p.Density, d.Density),
	}
}

type folderFilters struct {
	Flag, Colour, Tag, Extensions string
}

func (p browsingPreferences) overrides() browseOverrides {
	o := p.browseOverrides
	if f := p.Filters; f != nil {
		o.Flag, o.Colour, o.Tag, o.Extensions = &f.Flag, &f.Colour, &f.Tag, &f.Extensions
	}
	return o
}

func (p browsingPreferences) validate() {
	require(p.Filters == nil || (p.Flag == nil && p.Colour == nil && p.Tag == nil && p.Extensions == nil), 400, "Choose individual filters or a filter group")
	p.overrides().validate()
}

func (o browseOverrides) apply(d BrowseDefaults) BrowseDefaults {
	d.displayDefaults = o.displayDefaults.over(d.displayDefaults)
	if o.Sort != nil {
		d.Sort = *o.Sort
	}
	if o.Desc != nil {
		d.Desc = *o.Desc
	}
	if o.HideRaw != nil {
		d.HideRaw = *o.HideRaw
	}
	if o.Flag != nil {
		d.Flag = *o.Flag
	}
	if o.Colour != nil {
		d.Colour = *o.Colour
	}
	if o.Tag != nil {
		d.Tag = *o.Tag
	}
	if o.Extensions != nil {
		d.Extensions = *o.Extensions
	}
	return d
}

func (o browseOverrides) validate() {
	d := o.apply(BrowseDefaults{Sort: "name"})
	d.validate()
	if o.Tag != nil {
		*o.Tag = d.Tag
	}
	if o.Extensions != nil {
		*o.Extensions = d.Extensions
	}
}

func (s *Server) browsingPreferences(uid string) browseOverrides {
	var data []byte
	var p browsingPreferences
	if scanOptional(s.db.QueryRow("SELECT value FROM preferences WHERE uid=? AND kind='browsing'", uid), &data) {
		check(json.Unmarshal(data, &p))
	}
	return p.overrides()
}

// A directly shared folder still carries its source drive's Personal flag.
// Only that drive's owner places their explicit choices above their account.
func (v volume) ownerBrowsing(viewer string) *browseOverrides {
	if v.Personal && viewer != "" && viewer == v.privateOwner {
		return v.rules.Browsing
	}
	return nil
}

// Resolve from the current snapshots on each request. Keep the sparse
// drive rules intact for the editor and for future changes to the defaults.
func (s *Server) driveBrowsing(base, drive *browseOverrides) *BrowseDefaults {
	if base == nil && drive == nil {
		return nil
	}
	d := s.settings.Load().Browsing
	if base != nil {
		d = base.apply(d)
	}
	if drive != nil {
		d = drive.apply(d)
	}
	return &d
}

func (d *BrowseDefaults) validate() {
	require(d.Columns == nil || *d.Columns >= 0 && *d.Columns <= 7, 400, "Invalid file columns")
	require(d.Density == nil || *d.Density >= 75 && *d.Density <= 200, 400, "Invalid thumbnail size")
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
func (s *Server) listingOptions(r *http.Request, q url.Values, uid string, v *volume, p string, advanced bool) *photoQuery {
	v.hide = v.hide || q.Get("hidden") == "0"
	if q.Get("dirs") == "1" {
		return nil
	}
	if q.Get("defaults") != "1" {
		return s.photoQuery(r.Context(), q, uid, *v, p)
	}
	prefs := s.browsingPreferences(uid)
	d := s.settings.Load().Browsing
	if v.Browsing != nil {
		d = *v.Browsing
	}
	d = prefs.apply(d)
	if own := v.ownerBrowsing(uid); own != nil {
		d = own.apply(d)
	}
	if !q.Has("hidden") && d.ShowHidden != nil && !*d.ShowHidden {
		v.hide = true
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
	f := s.photoQuery(r.Context(), q, uid, *v, p)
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
		for part := range strings.SplitSeq(d.Extensions, ",") {
			ext := strings.TrimPrefix(strings.TrimSpace(part), ".")
			f.extensions["."+strings.ToLower(ext)] = true
		}
	}
	return f
}
