package server

import (
	"database/sql"
	"net/http"
	"os"
	"sync"
)

func validateStart(start string) {
	require(validHex(start, 24), 400, "Invalid upload request ID")
}

// A start can find an existing resumable upload. Remember the exact job
// returned by that request, never infer a cancellation from a path or hash.
func rememberStart(db executor, uid, start, id string) {
	if start != "" {
		run(db, "INSERT OR IGNORE INTO upload_starts VALUES(?,?,?,?)", uid, start, id, now()+86400)
	}
}

// An explicit resume or a replayed start identifies one job, even when
// a newer job for the same bytes exists. A NULL binding means cancelled.
func (s *Server) resolveStart(uid string, in manifest, key, expected, start string) string {
	if start != "" {
		var bound sql.NullString
		if scanOptional(s.db.QueryRow("SELECT id FROM upload_starts WHERE uid=? AND request=?", uid, start), &bound) {
			require(bound.Valid && (expected == "" || expected == bound.String), 409, "Upload request cancelled or changed")
			expected = bound.String
		}
	}
	const owned = " FROM uploads WHERE uid=? AND policy NOT IN ('guest','extract') AND NOT EXISTS (SELECT 1 FROM transient_uploads WHERE id=uploads.id)"
	if expected != "" {
		// Only a live record for this account can be repaired by reselecting the source.
		var matches bool
		found := scanOptional(s.db.QueryRow("SELECT vid=? AND path=? AND key=?"+owned+" AND id=? AND state IN ('active','publishing','done')", in.Volume, in.Path, key, uid, expected), &matches)
		require(found, 409, "Saved upload no longer available")
		require(matches, 409, "Choose the same file to resume this upload")
		return expected
	}
	var id string
	scanOptional(s.db.QueryRow("SELECT id"+owned+" AND vid=? AND path=? AND key=? AND state IN ('active','publishing')", uid, in.Volume, in.Path, key), &id)
	return id
}

type uploadCancellation struct {
	IDs, Starts []string
	// Present for delayed replays, including an empty map for starts
	// whose response never arrived. Interactive cancellation can interrupt
	// another writer, but an old browser receipt must not do so.
	Versions map[string]int64
}

func (s *Server) cancelUploads(w http.ResponseWriter, r *http.Request, u user) {
	var in uploadCancellation
	decode(r, &in)
	n := len(in.IDs) + len(in.Starts)
	require(n > 0 && n <= 1000, 400, "Select 1–1000 uploads")
	for _, id := range in.IDs {
		require(id != "" && len(id) <= 128, 400, "Invalid upload ID")
	}
	for _, start := range in.Starts {
		validateStart(start)
	}

	// Once the full selection has arrived, a disconnect must not stop us
	// partway through it. Commit before touching any staging files.
	pending, failed := s.abandonUploads(r, u, in)
	s.cleanupAbandoned(pending)
	s.Logger().Info("Upload cancellation processed", "actor", logID(u.ID), "cancelled", len(pending), "failed", len(failed))
	respond(w, object{"failed": failed})
}

func (s *Server) cleanupAbandoned(pending map[string]*os.Root) {
	var removed []string
	for id, root := range pending {
		lock := s.lockFor(id)
		if !lock.TryLock() {
			continue // The periodic sweep retries busy or unavailable parts.
		}
		err := removeStage(root, job{ID: id})
		lock.Unlock()
		if err == nil {
			removed = append(removed, id)
		} else {
			s.Logger().Error("Upload cleanup failed", "upload", logID(id), "reason", logReason(err))
		}
	}
	if len(removed) > 0 {
		run(s.db, "DELETE FROM uploads WHERE state='abandoned' AND id IN (SELECT value FROM json_each(?))", jsonText(removed))
	}
}

func (s *Server) abandonUploads(r *http.Request, u user, in uploadCancellation) (map[string]*os.Root, map[string]string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.revalidate(r, u)

	// Do not disclose whether an unknown ID belongs to somebody else. A
	// repeat after a lost response is a no-op, even for a completed upload.
	starts := map[string]string{}
	for _, row := range s.rows(`SELECT request,id FROM upload_starts
 WHERE uid=? AND id IS NOT NULL AND request IN (SELECT value FROM json_each(?))`, u.ID, jsonText(in.Starts)) {
		id := row["id"].(string)
		starts[row["request"].(string)] = id
		in.IDs = append(in.IDs, id)
	}
	ids := s.textColumn(`SELECT id FROM uploads WHERE id IN (SELECT value FROM json_each(?))
 AND uid=? AND policy NOT IN ('guest','extract') AND state IN ('active','publishing')
 AND NOT EXISTS (SELECT 1 FROM transient_uploads WHERE id=uploads.id)`, jsonText(in.IDs), u.ID)
	// A stripe may cover several selected uploads. Never wait for a writer
	// while holding mu, and keep acquired stripes through the commit so a
	// chunk cannot start between checking its version and cancelling it.
	locked := map[*sync.RWMutex]bool{}
	defer func() {
		for l := range locked {
			l.Unlock()
		}
	}()
	drives := map[string]volume{}
	pending := map[string]*os.Root{}
	failed := map[string]string{}
	var active []string
	for _, id := range ids {
		func() {
			defer func() {
				if e := recover(); e != nil {
					f := asFault(e)
					if f.Code >= 500 {
						s.Logger().Error("Upload cancellation failed", "upload", logID(id), "reason", logReason(e))
					}
					failed[id] = f.Message
				}
			}()
			j := s.load(id)
			v, ok := drives[j.Volume]
			if !ok {
				v = s.access(current, j.Volume, Write)
				drives[j.Volume] = v
			}
			j.checkAccess(v, Write)
			if j.State == "publishing" {
				s.recoverOne(v, j)
				j = s.load(id)
			}
			if j.State == "active" {
				if in.Versions != nil {
					l := s.lockFor(id)
					if !locked[l] {
						require(l.TryLock(), 409, "Upload busy. Review unfinished uploads.")
						locked[l] = true
					}
					var version int64
					var request string
					check(s.db.QueryRow("SELECT version,request FROM upload_activity WHERE id=?", id).Scan(&version, &request))
					require(in.Versions[id] == version || (request != "" && starts[request] == id), 409, "Upload has resumed. Review unfinished uploads.")
				}
				active = append(active, id)
				pending[id] = v.Root
			}
		}()
	}
	for start, id := range starts {
		if reason, ok := failed[id]; ok {
			failed[start] = reason
		}
	}
	s.tx(func(t *sql.Tx) {
		// A NULL job blocks a late start, including after a restart.
		if len(in.Starts) > 0 {
			run(t, "INSERT OR IGNORE INTO upload_starts SELECT ?,value,NULL,? FROM json_each(?)", u.ID, now()+86400, jsonText(in.Starts))
		}
		if len(active) > 0 {
			run(t, `UPDATE uploads SET state='abandoned' WHERE uid=? AND state='active'
 AND id IN (SELECT value FROM json_each(?))`, u.ID, jsonText(active))
		}
	})
	return pending, failed
}
