package server

import (
	"encoding/json"
	"net/http"
)

// Keep the server defaults independent of the storage path, shared volume
// rules and runtime settings drafts. Only storage edits affect upload reviews.
type privateDefaults struct {
	driveRules
	StorageRevision int
}

func (s *Server) loadPrivateDefaults() {
	d := privateDefaults{driveRules: driveRules{Deduplication: "automatic"}}
	var raw string
	if scanOptional(s.db.QueryRow("SELECT value FROM settings WHERE key='privateRules'"), &raw) {
		check(json.Unmarshal([]byte(raw), &d))
	}
	s.privateRules.Store(&d)
}

func (r *driveRules) applyPrivateDefaults(d driveRules) {
	i := r.Inherit
	if i == nil {
		// Existing private drive rows were complete storage configurations.
		return
	}
	if i.Retention {
		r.Retention = d.Retention
	}
	if i.Deduplication {
		r.Deduplication = d.Deduplication
	}
	if i.Organize {
		r.Organize = d.Organize
	}
	if i.Limits {
		r.MinSize, r.MaxSize, r.Free = d.MinSize, d.MaxSize, d.Free
		r.MaxFiles, r.HourFiles, r.HourBytes = d.MaxFiles, d.HourFiles, d.HourBytes
	}
}

// Return the inherited values alongside the owner's choices for the editor.
// Only the revision of the echoed defaults is used on write.
type rulesDraft struct {
	driveRules
	Defaults *driveRules `json:",omitempty"`
}

func (s *Server) respondRules(w http.ResponseWriter, v volume, rules driveRules) {
	draft := rulesDraft{driveRules: rules}
	if v.Personal {
		draft.Defaults = &s.privateRules.Load().driveRules
		draft.applyPrivateDefaults(*draft.Defaults)
	}
	respond(w, draft)
}

func (s *Server) privateRuleRoutes() {
	s.route("GET /api/v1/admin/private-rules", func(w http.ResponseWriter, r *http.Request, u user) {
		respond(w, s.privateRules.Load().driveRules)
	})
	s.route("PUT /api/v1/admin/private-rules", func(w http.ResponseWriter, r *http.Request, u user) {
		var in driveRules
		decode(r, &in)
		s.mu.Lock()
		defer s.mu.Unlock()
		old := s.privateRules.Load()
		require(in.Inherit == nil, 400, "Server defaults cannot inherit private drive rules")
		s.validateRules(volume{Personal: true, rules: old.driveRules}, in)
		if in.Deduplication == "" {
			in.Deduplication = "automatic"
		}
		in.Revision++
		next := privateDefaults{driveRules: in, StorageRevision: old.StorageRevision}
		if in.Retention != old.Retention || in.Deduplication != old.Deduplication || in.Organize != old.Organize ||
			in.MinSize != old.MinSize || in.MaxSize != old.MaxSize || in.Free != old.Free ||
			in.MaxFiles != old.MaxFiles || in.HourFiles != old.HourFiles || in.HourBytes != old.HourBytes {
			next.StorageRevision++
		}
		run(s.db, "INSERT OR REPLACE INTO settings VALUES('privateRules',?)", jsonText(next))
		s.privateRules.Store(&next)
		s.audit(u.ID, "Change private file defaults", "")
		respond(w, in)
	})
}
