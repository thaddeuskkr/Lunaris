package server

import (
	"cmp"
	"database/sql"
	"encoding/xml"
	"io/fs"
	"net/http"
	"slices"
	"strings"
	"time"
)

type folderRSS struct {
	XMLName     xml.Name       `xml:"rss"`
	Version     string         `xml:"version,attr"`
	Title       string         `xml:"channel>title"`
	Link        string         `xml:"channel>link"`
	Description string         `xml:"channel>description"`
	Items       []folderUpdate `xml:"channel>item"`
}

type folderUpdate struct {
	Title string `xml:"title"`
	Link  string `xml:"link"`
	Date  string `xml:"pubDate"`
	GUID  struct {
		Permalink bool   `xml:"isPermaLink,attr"`
		ID        string `xml:",chardata"`
	} `xml:"guid"`
}

func (s *Server) folderFeed(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	vid, p := q.Get("volume"), q.Get("path")
	for field := range q {
		require(field == "volume" || field == "path" || field == "hidden", 400, "Use the feed URL without credentials")
	}
	u := s.current(r)
	secure := s.basicTransport(r)
	if h := r.Header.Get("Authorization"); h != "" {
		require(secure, 403, "Use HTTPS for RSS authentication")
		if name, password, ok := r.BasicAuth(); ok && name == "lunaris" {
			u = s.deviceUser(password)
		} else if secret, ok := strings.CutPrefix(h, "Bearer "); ok {
			u = s.deviceUser(secret)
		}
	}
	if u.ID == "" {
		if secure {
			w.Header().Set("WWW-Authenticate", `Basic realm="Lunaris feeds"`)
		}
		fail(401, "Sign in or use an app password for this drive")
	}
	if u.device != nil {
		require(u.device.readonly && u.device.volume != "" && u.device.volume == vid, 403, "Use a read-only app password for this drive")
	}
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	u.home = s.openHome(u.ID)
	if u.home != nil {
		defer u.home.Root.Close()
	}
	v := s.access(u, vid, List|Read)
	v.hide = v.hide || q.Get("hidden") != "1"
	require(v.inspect(p, false).IsDir(), 400, "Select a folder")
	// Keep only the newest direct children. Live traversal reflects external
	// changes without depending on index freshness or exposing stale paths.
	type entry struct {
		name, location, version string
		modified                time.Time
	}
	order := func(a, b entry) int {
		if c := b.modified.Compare(a.modified); c != 0 {
			return c
		}
		return cmp.Compare(a.name, b.name)
	}
	const limit = 100
	recent := make([]entry, 0, 2*limit)
	v.walk(r.Context(), p, false, func(name string, st fs.FileInfo) {
		if st.IsDir() {
			return
		}
		item := entry{st.Name(), name, stamp(st), st.ModTime()}
		if len(recent) >= limit && order(recent[limit-1], item) <= 0 {
			return
		}
		recent = append(recent, item)
		if len(recent) == limit || len(recent) == 2*limit {
			slices.SortFunc(recent, order)
			recent = recent[:limit]
		}
	})
	slices.SortFunc(recent, order)
	recent = recent[:min(limit, len(recent))]
	feed := folderRSS{Version: "2.0", Title: v.Name, Link: s.Config.URL + "/drive/" + v.ID, Description: "Recently modified files in this folder."}
	s.tx(func(t *sql.Tx) {
		if p != "" {
			feed.Title += " / " + p
			feed.Link = s.Config.URL + "/item/" + fileID(t, v.ID, p)
		}
		for _, record := range recent {
			check(r.Context().Err())
			id := fileID(t, v.ID, record.location)
			it := folderUpdate{Title: record.name, Link: s.Config.URL + "/item/" + id, Date: record.modified.UTC().Format(time.RFC1123Z)}
			it.GUID.ID = digest(id + ":" + record.version)
			feed.Items = append(feed.Items, it)
		}
	})
	body, e := xml.Marshal(feed)
	check(e)
	etag := `"` + digest(string(body)) + `"`
	w.Header().Set("Content-Type", "application/rss+xml; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("ETag", etag)
	w.Header().Set("Vary", "Authorization, Cookie")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(304)
		return
	}
	if r.Method == "HEAD" {
		return
	}
	_, _ = w.Write([]byte(xml.Header))
	_, _ = w.Write(body)
}
