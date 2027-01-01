package server

import (
	"net/http"
	"strings"
)

// Effective access is always computed by the same drive and folder checks
// used for reads. Non-admins can only see their own contributing grants.
func (s *Server) accessSummary(w http.ResponseWriter, r *http.Request, u user) {
	q := r.URL.Query()
	v := s.access(u, q.Get("volume"), List)
	p := q.Get("path")
	st := v.inspect(p, false)
	rights := v.rightsAt(p)
	recipients := []object{}
	if available := allowedDirect(rights); available != 0 && p != "" {
		if !st.IsDir() {
			available &^= directUpload
		}
		recipients = s.rows(shareProfiles+`SELECT g.id,b.name,b.username,b.picture,g.rights & ?7 AS rights
 FROM (`+activeDirectShares+` AND f.path=?5 AND d.identity=?6) g JOIN profiles b ON b.id=g.recipient
 WHERE g.rights & ?7 & ?8 ORDER BY b.name COLLATE NOCASE,b.username,b.id`,
			u.ID, v.ID, s.settings.Load().OIDC.Only, directDelegate, p, linkIdentity(st), available, directView|directUpload)
		if len(recipients) > 0 {
			s.filterPictures(r, u, recipients)
		}
	}
	grants := []object{}
	restricted := []object{}
	if !v.Personal {
		grants = s.rows(`SELECT coalesce(a.name,g.name) AS name,g.id IS NOT NULL AS team,h.rights
 FROM grants h LEFT JOIN users a ON a.id=h.principal LEFT JOIN groups g ON g.id=h.principal
 WHERE h.vid=? AND h.rights<>0 AND (a.id IS NOT NULL OR g.id IS NOT NULL)
 AND (? OR a.id=? OR g.id IN (SELECT gid FROM members WHERE uid=?)) ORDER BY team,name`, v.ID, u.Admin, u.ID, u.ID)
		rules := v.restricted
		if u.Admin {
			rules = v.rules.Folders
		}
		folded := foldPath(p)
		for _, rule := range rules {
			rule.Path = foldPath(rule.Path)
			if !rule.covers(folded) {
				continue
			}
			var name string
			_ = s.db.QueryRow("SELECT name FROM users WHERE id=?1 UNION ALL SELECT name FROM groups WHERE id=?1", rule.Principal).Scan(&name)
			if name != "" {
				restricted = append(restricted, object{"name": name, "rights": rule.Rights, "folder": strings.Join(strings.Split(p, "/")[:strings.Count(rule.Path, "/")+1], "/")})
			}
		}
	}
	respond(w, object{"rights": rights, "private": v.Personal, "admin": u.Admin && !v.Personal,
		"grants": grants, "restrictions": restricted, "recipients": recipients,
		"publicFolder": insideFolder(s.linkLocations(v.ID).public, p)})
}

// Count successful metadata opens, download requests and completed uploads.
// No IP, user agent, URL, password or visitor identifiers are retained.
func recordVisit(db executor, id string, views, downloads, uploads int) {
	run(db, `INSERT INTO share_activity SELECT id,?,?,?,? FROM shares WHERE id=? ON CONFLICT(share)
 DO UPDATE SET views=views+excluded.views,downloads=downloads+excluded.downloads,uploads=uploads+excluded.uploads,last=max(last,excluded.last)`, views, downloads, uploads, now(), id)
}

type guestResponse struct {
	http.ResponseWriter
	status int
}

func (w *guestResponse) WriteHeader(status int) {
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}
func (w *guestResponse) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (s *Server) visit(w http.ResponseWriter, r *http.Request, link publicShare, fn func(http.ResponseWriter)) {
	if r.Method != "GET" {
		fn(w)
		return
	}
	action := publicAction(r)
	if action == "/download" || action == "/preview" {
		d := s.limits(link.owner.ID).down.admin.download(w, r)
		defer d.down.streams.Add(-1)
		w = d
	}
	switch action {
	case "":
		fn(w)
		recordVisit(s.db, link.id, 1, 0, 0)
	case "/download":
		response := &guestResponse{w, 200}
		fn(response)
		if (response.status == 200 || response.status == 206) && r.Context().Err() == nil {
			recordVisit(s.db, link.id, 0, 1, 0)
		}
	default:
		fn(w)
	}
}
