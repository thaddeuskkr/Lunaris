package server

import (
	"database/sql"
	"net/http"
	"strings"
	"unicode/utf8"
)

type deviceGrant struct {
	id, volume string
	readonly   bool
}

func (g deviceGrant) filter(volumes []volume) []volume {
	out := volumes[:0]
	for _, v := range volumes {
		if g.volume != "" && g.volume != v.ID {
			continue
		}
		v.Rights &^= Share
		if g.readonly {
			v.Rights &= List | Read
		}
		if v.Rights != 0 {
			out = append(out, v)
		}
	}
	return out
}

// Never upgrade automation credentials to browser sessions, administration,
// share creation or control of the user's other devices.
func deviceEndpoint(r *http.Request) bool {
	// Match the router's method and pattern. New operations in these
	// namespaces require explicit approval for automation credentials.
	switch r.Pattern {
	case "GET /api/v1/me", "GET /api/v1/index", "GET /api/v1/size", "GET /api/v1/usage",
		"GET /api/v1/files", "POST /api/v1/files", "GET /api/v1/files/{id}",
		"GET /api/v1/files/{id}/entries", "GET /api/v1/files/{id}/text",
		"GET /api/v1/files/{id}/playlist", "GET /api/v1/files/{id}/metadata",
		"GET /api/v1/files/{id}/histogram", "GET /api/v1/files/{id}/thumbnail",
		"GET /api/v1/files/{id}/waveform", "GET /api/v1/files/{id}/stream",
		"POST /api/v1/uploads/plan", "POST /api/v1/uploads", "GET /api/v1/uploads",
		"GET /api/v1/uploads/{id}", "PUT /api/v1/uploads/{id}/{index}",
		"POST /api/v1/uploads/{id}/finish", "GET /api/v1/uploads/{id}/content",
		"DELETE /api/v1/uploads/{id}", "POST /api/v1/prune", "POST /api/v1/archive",
		"POST /api/v1/archives", "GET /api/v1/archives/{id}":
		return true
	}
	return false
}

func (s *Server) deviceUser(secret string) (u user) {
	if !strings.HasPrefix(secret, "lun_") || len(secret) != 52 || s.settings.Load().Revision == 0 {
		return
	}
	var grant deviceGrant
	var last int64
	e := s.db.QueryRow(`SELECT u.id,u.name,u.admin,u.subject IS NOT NULL,d.id,coalesce(d.vid,''),d.readonly,d.lastused
 FROM app_passwords d JOIN users u ON u.id=d.uid
 WHERE d.secret=? AND (d.expires=0 OR d.expires>?) AND u.disabled=0 AND (?=0 OR u.subject IS NOT NULL)`, digest(secret), now(), s.settings.Load().OIDC.Only).
		Scan(&u.ID, &u.Name, &u.Admin, &u.OIDC, &grant.id, &grant.volume, &grant.readonly, &last)
	if e == sql.ErrNoRows {
		return user{}
	}
	check(e)
	u.device = &grant
	if last < now()-60 {
		run(s.db, "UPDATE app_passwords SET lastused=? WHERE id=? AND lastused=?", now(), grant.id, last)
	}
	return
}

func (s *Server) appPasswordRoutes() {
	s.route("GET /api/v1/devices", func(w http.ResponseWriter, r *http.Request, u user) {
		respond(w, s.rows(`SELECT id,label,created,expires,lastused,coalesce(vid,'') AS volume,readonly
     FROM app_passwords WHERE uid=? AND (expires=0 OR expires>?) ORDER BY created DESC,id`, u.ID, now()))
	})
	s.storageRoute("POST /api/v1/devices", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			Label, Volume string
			Readonly      bool
			TTL           int64
		}
		decode(r, &in)
		in.Label = strings.TrimSpace(in.Label)
		require(in.Label != "" && utf8.RuneCountInString(in.Label) <= 80 && !strings.ContainsAny(in.Label, "\x00\r\n"), 400, "Enter a device name up to 80 characters")
		require(in.TTL >= 0 && in.TTL <= 365*86400, 400, "Choose an expiry of up to one year")
		if in.Volume != "" {
			s.access(u, in.Volume, List)
		}
		expires := int64(0)
		if in.TTL != 0 {
			expires = now() + in.TTL
		}
		id, secret := token(), "lun_"+token()
		// Bind creation to a still-live interactive session in the same statement.
		res := run(s.db, `INSERT INTO app_passwords(id,uid,secret,label,created,expires,vid,readonly)
     SELECT ?,?,?,?,?,?,nullif(?,''),? FROM sessions WHERE id=? AND uid=? AND expires>?`,
			id, u.ID, digest(secret), in.Label, now(), expires, in.Volume, in.Readonly, session(r), u.ID, now())
		n, e := res.RowsAffected()
		check(e)
		require(n == 1, 401, "Sign in again")
		s.audit(u.ID, "Create app password", "")
		respond(w, object{"id": id, "password": secret, "expires": expires})
	})
	s.route("DELETE /api/v1/devices/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		res := run(s.db, "DELETE FROM app_passwords WHERE uid=? AND id=?", u.ID, r.PathValue("id"))
		n, e := res.RowsAffected()
		check(e)
		require(n == 1, 404, "App password not found")
		s.audit(u.ID, "Revoke app password", "")
		respond(w, true)
	})
}
