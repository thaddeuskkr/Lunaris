package server

import (
	"encoding/json"
	"net/http"
	"slices"
)

type transferPreferences struct {
	UploadLimit   int    `json:"uploadLimit"`
	DownloadLimit int    `json:"downloadLimit"`
	Parallel      int    `json:"parallel"`
	Chunks        int    `json:"chunks"`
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
	p := preferences{Watermark: defaultWatermark(), Theme: "system", Transfers: transferPreferences{Parallel: 2, Chunks: 3, Policy: "skip"}}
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
	return p
}

func (s *Server) preferenceRoutes() {
	s.storageRoute("GET /api/v1/preferences/watermark", s.watermarkSettings)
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
			var p transferPreferences
			decode(r, &p)
			require(p.Parallel >= 1 && p.Parallel <= 6 && slices.Contains([]int{1, 2, 3, 4, 6, 8}, p.Chunks), 400, "Invalid transfer concurrency")
			require(slices.Contains([]string{"ask", "rename", "replace", "fail", "different", "newer", "skip"}, p.Policy) && slices.Contains([]int{0, 3600, 86400, 604800, 2592000}, p.TTL), 400, "Invalid upload policy or expiry")
			for _, rate := range []int{p.UploadLimit, p.DownloadLimit} {
				require(rate == 0 || rate >= 32 && rate <= 1048576, 400, "Choose unlimited or 32–1048576 KiB/s")
			}
			value = p
			s.bandwidthMu.Lock()
			defer s.bandwidthMu.Unlock()
		default:
			fail(404, "Unknown preference")
		}
		run(s.db, "INSERT OR REPLACE INTO preferences(uid,kind,value) VALUES(?,?,?)", u.ID, kind, jsonText(value))
		if p, ok := value.(transferPreferences); ok {
			if b, ok := s.bandwidth.Load(u.ID); ok {
				b.(*bandwidth).set(p, s.bandwidthCap(u.ID))
			}
		}
		respond(w, true)
	})
}
