package server

import (
	"encoding/json"
	"net/http"
	"slices"
)

type transferPreferences struct {
	UploadLimit   int    `json:"uploadLimit"`
	DownloadLimit int    `json:"downloadLimit"`
	Parallel      int    `json:"parallel,omitempty"`
	Chunks        int    `json:"chunks,omitempty"`
	Policy        string `json:"policy"`
	TTL           int    `json:"ttl"`
}

type preferences struct {
	Browsing  browsingPreferences `json:"browsing"`
	Watermark watermark           `json:"watermark"`
	Theme     string              `json:"theme"`
	Transfers transferPreferences `json:"transfers"`
}

func (s *Server) preferences(uid string) preferences {
	c := s.settings.Load().UploadConcurrency
	p := preferences{Watermark: defaultWatermark(), Theme: "system", Transfers: transferPreferences{Parallel: c.Parallel, Chunks: c.Chunks, Policy: "skip"}}
	for _, row := range s.rows("SELECT kind,value FROM preferences WHERE uid=?", uid) {
		value := []byte(row["value"].(string))
		switch row["kind"] {
		case "browsing":
			check(json.Unmarshal(value, &p.Browsing))
		case "watermark":
			check(json.Unmarshal(value, &p.Watermark))
		case "theme":
			check(json.Unmarshal(value, &p.Theme))
		case "transfers":
			check(json.Unmarshal(value, &p.Transfers))
		}
	}
	// Apply current caps without rewriting the account's saved choices.
	p.Transfers.Parallel = min(p.Transfers.Parallel, c.MaxParallel)
	p.Transfers.Chunks = min(p.Transfers.Chunks, c.MaxChunks)
	return p
}

func (s *Server) preferenceRoutes() {
	s.storageRoute("GET /api/v1/preferences/watermark", s.watermarkSettings)
	s.route("PATCH /api/v1/preferences/transfers", s.saveTransferPreferences)
	s.route("PUT /api/v1/preferences/{kind}", func(w http.ResponseWriter, r *http.Request, u user) {
		kind := r.PathValue("kind")
		var value any
		switch kind {
		case "browsing":
			var p browsingPreferences
			decode(r, &p)
			p.validate()
			value = p
		case "watermark":
			var mark watermark
			decode(r, &mark)
			value = json.RawMessage(mark.encode())
		case "theme":
			var theme string
			decode(r, &theme)
			require(theme == "light" || theme == "dark" || theme == "system", 400, "Choose light, dark or system")
			value = theme
		case "transfers":
			s.saveTransferPreferences(w, r, u)
			return
		default:
			fail(404, "Unknown preference")
		}
		run(s.db, "INSERT OR REPLACE INTO preferences(uid,kind,value) VALUES(?,?,?)", u.ID, kind, jsonText(value))
		respond(w, true)
	})
}

func (s *Server) saveTransferPreferences(w http.ResponseWriter, r *http.Request, u user) {
	var edit struct {
		UploadLimit, DownloadLimit, Parallel, Chunks, TTL *int
		Policy                                            *string
	}
	decode(r, &edit)
	s.bandwidthMu.Lock()
	defer s.bandwidthMu.Unlock()
	// Patch the stored choices, never the capped values returned by /me.
	// Missing speed overrides continue to inherit the server defaults.
	p := transferPreferences{Policy: "skip"}
	if r.Method == "PATCH" {
		var raw string
		if scanOptional(s.db.QueryRow("SELECT value FROM preferences WHERE uid=? AND kind='transfers'", u.ID), &raw) {
			check(json.Unmarshal([]byte(raw), &p))
		}
	} else {
		require(edit.Parallel != nil && edit.Chunks != nil && edit.Policy != nil, 400, "Missing transfer settings")
	}
	c := s.settings.Load().UploadConcurrency
	if edit.Parallel != nil {
		p.Parallel = *edit.Parallel
		require(p.Parallel >= 1 && p.Parallel <= c.MaxParallel, 400, "Invalid transfer concurrency")
	}
	if edit.Chunks != nil {
		p.Chunks = *edit.Chunks
		require(validChunks(p.Chunks) && p.Chunks <= c.MaxChunks, 400, "Invalid transfer concurrency")
	}
	if edit.Policy != nil {
		p.Policy = *edit.Policy
	}
	if edit.TTL != nil {
		p.TTL = *edit.TTL
	}
	if edit.UploadLimit != nil {
		p.UploadLimit = *edit.UploadLimit
	}
	if edit.DownloadLimit != nil {
		p.DownloadLimit = *edit.DownloadLimit
	}
	require(slices.Contains([]string{"ask", "rename", "replace", "fail", "different", "newer", "skip"}, p.Policy) && slices.Contains([]int{0, 3600, 86400, 604800, 2592000}, p.TTL), 400, "Invalid upload policy or expiry")
	for _, rate := range []int{p.UploadLimit, p.DownloadLimit} {
		require(rate == 0 || rate >= 32 && rate <= 1048576, 400, "Choose unlimited or 32–1048576 KiB/s")
	}
	run(s.db, "INSERT OR REPLACE INTO preferences(uid,kind,value) VALUES(?,'transfers',?)", u.ID, jsonText(p))
	if b, ok := s.bandwidth.Load(u.ID); ok {
		b.(*bandwidth).set(p, s.bandwidthCap(u.ID))
	}
	respond(w, true)
}
