package server

import (
	"net/http"
	"strconv"
	"strings"
)

// Store only an account snapshot and a fixed action for private operations.
// Never use request URLs, secrets, error strings or request bodies here.
func (s *Server) audit(actor, action, target string) {
	_, e := s.db.Exec(`INSERT INTO audit_log(at,account,action,target) VALUES(?,coalesce((SELECT name FROM users WHERE id=?),?),?,?)`, now(), actor, map[bool]string{true: "Guest", false: "Removed account"}[actor == ""], action, target)
	if e != nil {
		s.Logger().Error("Could not record audit event", "reason", logReason(e))
	}
	// Keep targets and account names in the protected audit log. HTTP
	// outcomes and upload publication already include transfer details.
	switch action {
	case "Failed sign-in", "download", "Download archive", "Download prepared archive", "upload":
	case "Email queue error", "Share email delivery failed":
		s.Logger().Error(action)
	default:
		s.Logger().Info("Activity", "action", action, "actor", logID(actor))
	}
}
func (s *Server) auditFile(v volume, actor, action, p, dest string) {
	target := ""
	if !v.Personal && v.ID != "" {
		target = v.Name
		if p != "" {
			target += " / " + p
		}
		if dest != "" && dest != p {
			target += " → " + dest
		}
	}
	s.audit(actor, action, target)
}
func (s *Server) auditLog(w http.ResponseWriter, r *http.Request, u user) {
	require(u.Admin, 403, "Administrator required")
	q := r.URL.Query()
	before := int64(1<<63 - 1)
	if b := q.Get("before"); b != "" {
		n, e := strconv.ParseInt(b, 10, 64)
		require(e == nil && n > 0, 400, "Invalid cursor")
		before = n
	}
	term := strings.TrimSpace(q.Get("q"))
	require(len(term) <= 256, 400, "Search too long")
	rows := s.rows(`SELECT id,at,account,action,target FROM audit_log WHERE id<? AND at>=?
 AND (?='' OR instr(lower(account||' '||action||' '||target),lower(?))>0) ORDER BY id DESC LIMIT 101`, before, now()-90*86400, term, term)
	cursor := ""
	if len(rows) > 100 {
		rows = rows[:100]
		cursor = strconv.FormatInt(rows[99]["id"].(int64), 10)
	}
	respond(w, object{"items": rows, "before": cursor})
}
func accessNames(rights int) string {
	if rights == 0 {
		return "No access"
	}
	if rights == All {
		return "Full access"
	}
	var names []string
	for bit, name := range []string{"List", "Read", "Write", "Delete", "Share", "Move"} {
		if rights&(1<<bit) != 0 {
			names = append(names, name)
		}
	}
	return strings.Join(names, ", ")
}
func (s *Server) auditAdmin(actor, kind, id, name string, create, remove bool) {
	action := "Update "
	if create {
		action = "Create "
	}
	if remove {
		action = "Remove "
	}
	if kind == "revoke" {
		action = "Revoke sessions"
		kind = ""
	}
	if name == "" {
		_ = s.db.QueryRow("SELECT name FROM users WHERE id=?1 UNION ALL SELECT name FROM groups WHERE id=?1 UNION ALL SELECT name FROM volumes WHERE id=?1", id).Scan(&name)
	}
	s.audit(actor, action+kind, name)
}
