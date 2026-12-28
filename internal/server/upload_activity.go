package server

import (
	"database/sql"
	"net/http"
)

// Activity is independent of a drive's live sharing settings. The revision
// lets a browser retry a lost cancellation without discarding newer work.
func advanceUpload(db interface {
	QueryRow(string, ...any) *sql.Row
}, id, request string) int64 {
	var version int64
	err := db.QueryRow(`UPDATE upload_activity SET touched=?,version=version+1,request=?
 WHERE id=? RETURNING version`, now(), request, id).Scan(&version)
	if err != sql.ErrNoRows {
		check(err)
	}
	return version
}

// Resuming a saved upload can involve a long local hash pass before the
// manifest is ready. Browsing history or polling status must not renew it.
func (s *Server) touchUpload(w http.ResponseWriter, r *http.Request, u user) {
	id := r.PathValue("id")
	lock := s.lockFor(id)
	lock.RLock()
	defer lock.RUnlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	j, _ := s.owned(u, id, Write)
	require(j.State == "active", 409, "Upload unavailable")
	respond(w, object{"version": advanceUpload(s.db, id, "")})
}

func (s *Server) expireIdleUploads() {
	days := s.settings.Load().UploadInactivityDays
	if days <= 0 {
		return
	}
	// Only collect candidates here. Both the policy and the last activity
	// can change before we own a job. Never queue behind an active writer.
	for _, id := range s.textColumn(`SELECT a.id FROM upload_activity a JOIN uploads u ON u.id=a.id
 WHERE a.touched<=? AND u.state='active'`, now()-int64(days)*86400) {
		s.expireIdleUpload(id)
	}
}

func (s *Server) expireIdleUpload(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	lock := s.lockFor(id)
	if !lock.TryLock() {
		return
	}
	defer lock.Unlock()
	days := s.settings.Load().UploadInactivityDays
	if days <= 0 {
		return
	}
	// Commit the decision first. The normal abandoned-job sweep removes
	// only the staging path and can retry after a restart or disk failure.
	run(s.db, `UPDATE uploads SET state='abandoned'
 WHERE id=? AND state='active' AND policy NOT IN ('guest','extract')
 AND NOT EXISTS (SELECT 1 FROM transient_uploads WHERE id=uploads.id)
 AND EXISTS (SELECT 1 FROM upload_activity WHERE id=uploads.id AND touched<=?)`,
		id, now()-int64(days)*86400)
}
