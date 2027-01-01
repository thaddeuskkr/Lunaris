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
	disk := u.home
	if id := r.URL.Query().Get("volume"); id != "" {
		v := s.access(u, id, List)
		require(v.permits("", List), 403, "Permission denied")
		disk = &v
	}
	used := s.used(r.Context(), u)
	limit := s.storageLimit(u.ID)
	result := object{"used": used, "total": limit, "limit": limit, "reserved": s.accountReservations(u.ID, "")}
	if limit == 0 {
		dir, e := disk.Root.Open(".")
		check(e)
		defer dir.Close()
		var st syscall.Statfs_t
		check(syscall.Fstatfs(int(dir.Fd()), &st))
		// Account totals are logical bytes and may span multiple disks. Use
		// the filesystem's available blocks, excluding space reserved by the OS.
		result["total"] = st.Blocks * uint64(st.Bsize)
		result["available"] = min(st.Blocks, uint64(max(0, int64(st.Bavail)))) * uint64(st.Bsize)
		if !disk.Personal {
			result["volume"] = disk.ID
		}
	}
	respond(w, result)
}

func (s *Server) accountReservations(uid, except string) int64 {
	var reserved int64
	check(s.db.QueryRow(`SELECT coalesce(sum(size-coalesce(m.account,0)),0)
 FROM uploads LEFT JOIN move_credits m USING(id)
 WHERE uid=? AND id<>? AND state IN ('active','publishing','guest')`, uid, except).Scan(&reserved))
	return reserved
}

func checkSpace(used, reserved, extra, limit int64, message string) {
	require(used <= limit && reserved <= limit-used && extra <= limit-used-reserved, 413, message)
}

// Call under mu so two transfers cannot reserve the same space.
func (s *Server) quota(ctx context.Context, u user, v volume, extra int64, except string, credit moveCredit) {
	// Check both limits against a single walk even in strict mode.
	maxFiles := v.rules.MaxFiles
	capped := !v.Personal && v.Quota > 0
	if capped || maxFiles > 0 {
		var files, reserved int64
		check(s.db.QueryRow(`SELECT coalesce(sum(coalesce(t.files,1)-coalesce(m.files,0)),0),coalesce(sum(size-coalesce(m.drive,0)),0)
 FROM uploads LEFT JOIN tree_reservations t USING(id) LEFT JOIN move_credits m USING(id)
 WHERE vid=? AND id<>? AND state IN ('active','publishing','guest')`, v.ID, except).Scan(&files, &reserved))
		usage := s.driveUsage(ctx, v)
		if maxFiles > 0 {
			require(files < maxFiles && usage.files < maxFiles-files, 413, "Drive file limit reached")
		}
		if capped {
			checkSpace(usage.bytes+s.retainedBytes(v.ID), reserved, extra-credit.drive, v.Quota, "Volume quota exceeded")
		}
	}
	limit := s.storageLimit(u.ID)
	if limit > 0 {
		reserved := s.accountReservations(u.ID, except)
		checkSpace(s.accountUsage(ctx, u), reserved, extra-credit.account, limit, "Storage limit exceeded")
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
	v.rules.MaxFiles = 0 // This transfer already has its file slot.
	s.quota(ctx, u, v, j.Size, j.ID, moveCredit{})
}
