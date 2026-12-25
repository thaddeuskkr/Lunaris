package server

import (
	"encoding/json"
	"net/http"
	"slices"
)

type transferPreferences struct {
	Parallel int    `json:"parallel"`
	Chunks   int    `json:"chunks"`
	Policy   string `json:"policy"`
	TTL      int    `json:"ttl"`
}

type preferences struct {
	Theme     string              `json:"theme"`
	Transfers transferPreferences `json:"transfers"`
}

func (s *Server) preferences(uid string) preferences {
	p := preferences{Theme: "system", Transfers: transferPreferences{Parallel: 2, Chunks: 3, Policy: "rename"}}
	for _, row := range s.rows("SELECT kind,value FROM preferences WHERE uid=?", uid) {
		value := []byte(row["value"].(string))
		switch row["kind"] {
		case "theme":
			check(json.Unmarshal(value, &p.Theme))
		case "transfers":
			check(json.Unmarshal(value, &p.Transfers))
		}
	}
	return p
}

func (s *Server) preferenceRoutes() {
	s.route("PUT /api/v1/preferences/{kind}", func(w http.ResponseWriter, r *http.Request, u user) {
		kind := r.PathValue("kind")
		var value any
		switch kind {
		case "theme":
			var theme string
			decode(r, &theme)
			require(theme == "light" || theme == "dark" || theme == "system", 400, "Choose light, dark or system")
			value = theme
		case "transfers":
			var p transferPreferences
			decode(r, &p)
			require(p.Parallel >= 1 && p.Parallel <= 6 && slices.Contains([]int{1, 2, 3, 4, 6, 8}, p.Chunks), 400, "Invalid transfer concurrency")
			require(slices.Contains([]string{"rename", "replace", "fail"}, p.Policy) && slices.Contains([]int{0, 3600, 86400, 604800, 2592000}, p.TTL), 400, "Invalid upload policy or expiry")
			value = p
		default:
			fail(404, "Unknown preference")
		}
		b, e := json.Marshal(value)
		check(e)
		run(s.db, "INSERT OR REPLACE INTO preferences(uid,kind,value) VALUES(?,?,?)", u.ID, kind, string(b))
		respond(w, true)
	})
}
