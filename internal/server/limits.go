package server

import (
	"context"
	"net/http"
	"syscall"
)

func validateLimit(n int64) {
	require(n >= 0 && n <= 1<<53-1, 400, "Storage limits must be non-negative whole bytes up to 9,007,199,254,740,991")
}

// A missing override inherits. Zero is explicitly unlimited, so it only
// wins among multiple groups if there are no finite group limits.
const effectiveLimit = `coalesce(l.bytes,
 (SELECT coalesce(min(nullif(g.bytes,0)),min(g.bytes)) FROM members m
 JOIN group_limits g ON g.gid=m.gid WHERE m.uid=u.id),?)`

func (s *Server) storageLimit(uid string) int64 {
	var limit int64
	check(s.db.QueryRow("SELECT "+effectiveLimit+" FROM users u LEFT JOIN user_limits l ON l.uid=u.id WHERE u.id=?", s.settings.Load().DefaultStorageLimit, uid).Scan(&limit))
	return limit
}

func (s *Server) usage(w http.ResponseWriter, r *http.Request, u user) {
	used := s.used(r.Context(), u)
	limit := s.storageLimit(u.ID)
	total := uint64(limit)
	if limit == 0 {
		dir, e := u.home.Root.Open(".")
		check(e)
		defer dir.Close()
		var st syscall.Statfs_t
		check(syscall.Fstatfs(int(dir.Fd()), &st))
		total = st.Blocks * uint64(st.Bsize)
	}
	respond(w, object{"used": used, "total": total, "limit": limit, "reserved": s.accountReservations(u.ID, "")})
}

func (s *Server) accountReservations(uid, except string) int64 {
	var reserved int64
	check(s.db.QueryRow("SELECT coalesce(sum(size),0) FROM uploads WHERE uid=? AND id<>? AND state IN ('active','publishing','guest')", uid, except).Scan(&reserved))
	return reserved
}

func checkSpace(used, reserved, extra, limit int64, message string) {
	require(used <= limit && reserved <= limit-used && extra <= limit-used-reserved, 413, message)
}

// Call under mu so two transfers cannot reserve the same space.
func (s *Server) quota(ctx context.Context, u user, v volume, extra int64, except string) {
	var reserved int64
	if !v.Personal && v.Quota > 0 {
		check(s.db.QueryRow("SELECT coalesce(sum(size),0) FROM uploads WHERE vid=? AND id<>? AND state IN ('active','publishing','guest')", v.ID, except).Scan(&reserved))
		checkSpace(v.size(ctx, ""), reserved, extra, v.Quota, "Volume quota exceeded")
	}
	limit := s.storageLimit(u.ID)
	if limit > 0 {
		reserved = s.accountReservations(u.ID, except)
		checkSpace(s.used(ctx, u), reserved, extra, limit, "Storage limit exceeded")
	}
	if limit == 0 {
		delete(s.approved, u.ID)
	} else {
		s.approved[u.ID] = limit
	}
}

// Existing reservations already cover every chunk. Revalidate them after
// restart or a limit reduction without scanning the home for every PUT.
func (s *Server) checkReservation(ctx context.Context, u user, v volume, j job) {
	limit := s.storageLimit(u.ID)
	if limit == 0 {
		return
	}
	require(u.home != nil, 409, "Personal storage unavailable")
	s.mu.RLock()
	previous := s.approved[u.ID]
	s.mu.RUnlock()
	if previous > 0 && previous <= limit {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.quota(ctx, u, v, j.Size, j.ID)
}
