package server

import (
	"context"
	"io/fs"
	"time"
)

// Only admission uses snapshots. Reads of /usage remain live. Mutations
// and snapshots share Server.mu; pending reservations and retained drive
// bytes are always read from SQLite. External writers are reconciled on
// the next admission after the deadline, or on every check in strict mode.
type quotaSnapshot struct {
	bytes, files int64
	until        time.Time
}

func (s *Server) driveUsage(ctx context.Context, v volume) quotaSnapshot {
	q := s.driveTotals[v.ID]
	if time.Now().Before(q.until) {
		return q
	}
	q = quotaSnapshot{}
	v.unrestricted().walk(ctx, "", true, func(_ string, st fs.FileInfo) {
		if !st.IsDir() {
			q.bytes += st.Size()
			q.files++
		}
	})
	q.until = time.Now().Add(s.quotaInterval)
	s.driveTotals[v.ID] = q
	return q
}

func (s *Server) accountUsage(ctx context.Context, u user) int64 {
	require(u.home != nil, 409, "Personal storage unavailable")
	q := s.accountTotals[u.ID]
	if !time.Now().Before(q.until) {
		q.bytes = s.used(ctx, u)
		q.until = time.Now().Add(s.quotaInterval)
		s.accountTotals[u.ID] = q
	}
	return q.bytes
}

func (s *Server) addedFile(vid, uid string, size int64) {
	if q, ok := s.driveTotals[vid]; ok {
		q.bytes += size
		q.files++
		s.driveTotals[vid] = q
	}
	if q, ok := s.accountTotals[uid]; ok {
		q.bytes += size
		s.accountTotals[uid] = q
	}
}

// Moves across drives, replacements, retained trees and restores can
// affect several owners. Recount lazily rather than guessing attribution.
func (s *Server) invalidateUsage(vid string) {
	delete(s.driveTotals, vid)
	clear(s.accountTotals)
}
