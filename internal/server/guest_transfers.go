package server

import (
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// A public link isn't a resume credential. Multiple strangers may have it.
// Use an independent random per-submission secret and keep an expiring
// receipt so retrying a lost response never publishes a second copy.
func guestSecret(r *http.Request) string {
	secret := r.Header.Get("X-Lunaris-Resume")
	require(validHex(secret, 24), 400, "Invalid upload key")
	return digest(secret)
}

// guest_jobs.done retains its original 0/1 values for pending and
// published jobs. Keep cancellations until the same receipt expiry.
const (
	guestPending = iota
	guestPublished
	guestCancelled
)

// All phases, including rechecks after streaming, resolve the original
// share again. A direct grant also requires a current recipient session.
func (s *Server) withSharedUpload(w http.ResponseWriter, r *http.Request, fn func(guestTarget)) {
	if r.PathValue("token") != "" {
		s.withGuest(w, r, guestWrite, fn)
		return
	}
	u := s.current(r)
	require(u.ID != "", 401, "Sign in required")
	id := r.PathValue("grant")
	if id == "" {
		id = r.PathValue("id")
	}
	s.withDirect(id, u, directUpload, func(g guestTarget) {
		require(g.info.IsDir(), 400, "Select a shared folder")
		g.drive.required |= Write
		fn(g)
	})
}

func (s *Server) guestTransferRoutes() {
	for _, base := range []string{publicBase + "/uploads", "/api/v1/direct-shares/{grant}/uploads"} {
		route := func(pattern string, fn func(http.ResponseWriter, *http.Request, guestTarget)) {
			handler := func(w http.ResponseWriter, r *http.Request) {
				s.withSharedUpload(w, r, func(g guestTarget) {
					require(g.info.IsDir(), 400, "Select a shared folder")
					fn(w, r, g)
				})
			}
			if strings.HasPrefix(base, publicBase) {
				s.entryRoute(pattern, func(w http.ResponseWriter, r *http.Request) {
					s.rootsMu.RLock()
					defer s.rootsMu.RUnlock()
					handler(w, r)
				})
			} else {
				s.storageRoute(pattern, func(w http.ResponseWriter, r *http.Request, _ user) { handler(w, r) })
			}
		}
		route("POST "+base, s.guestStart)
		route("GET "+base+"/{id}/{index}", func(w http.ResponseWriter, r *http.Request, g guestTarget) {
			j, done := s.guestJob(r, g)
			if done {
				respond(w, object{"id": r.PathValue("id"), "state": "done", "confirmed": true, "writing": false, "version": 0})
				return
			}
			s.chunkStatus(w, j, r.PathValue("index"))
		})
		route("PUT "+base+"/{id}/{index}", s.guestPart)
		route("POST "+base+"/{id}/finish", s.guestFinish)
		route("DELETE "+base, s.guestCancel)
		route("DELETE "+base+"/{id}", s.guestCancel)
	}
}
func (s *Server) guestStart(w http.ResponseWriter, r *http.Request, g guestTarget) {
	var in manifest
	decodeJSON(r, &in, 18<<20, "Invalid manifest")
	require(in.Path == "" && in.Volume == "" && in.Review == "" && in.Policy == "" && in.TTL == 0 && in.Mtime == 0 && in.Size >= 0 && in.Size <= 8<<40 && in.Chunk == indexChunk(in.Size) && int64(len(in.Hashes)) == (in.Size+in.Chunk-1)/in.Chunk, 400, "Invalid guest upload")
	in.validateHashes("Invalid digest")
	secret := guestSecret(r)
	hashes := strings.Join(in.Hashes, "")
	in.Policy = "guest"
	s.mu.Lock()
	defer s.mu.Unlock()
	s.withSharedUpload(w, r, func(g guestTarget) {
		in.Path = g.destination(r)
		key := hashManifest(fmt.Sprintf("%s:%d:", in.Path, in.Size), hashes)
		var id, stored string
		var done int
		err := s.db.QueryRow("SELECT id,manifest,done FROM guest_jobs WHERE share=? AND secret=?", g.link.id, secret).Scan(&id, &stored, &done)
		newUpload := err == sql.ErrNoRows
		if newUpload {
			// Limit anonymous outstanding work, including zero-byte jobs.
			var pending int
			check(s.db.QueryRow("SELECT count(*) FROM guest_jobs WHERE share=? AND done=0", g.link.id).Scan(&pending))
			require(pending < 100, 429, "This link has too many unfinished uploads")
			s.admitUpload(r.Context(), g.link.owner, g.drive, in.Size, "")
			id = token()
			s.tx(func(t *sql.Tx) {
				insertManifest(t, id, g.link.owner.ID, g.drive.ID, in, hashes, key)
				if dest := g.drive.organized(in.Path, now()); dest != in.Path {
					run(t, "INSERT INTO upload_routes VALUES(?,?)", id, dest)
				}
				run(t, "INSERT INTO guest_jobs(id,share,secret,manifest,touched) VALUES(?,?,?,?,?)", id, g.link.id, secret, key, now())
			})
		} else {
			check(err)
			require(done != guestCancelled, 409, "Upload cancelled")
			require(stored == key, 409, "Select the original file and destination")
			if done == guestPublished {
				respond(w, object{"state": "done", "id": id})
				return
			}
		}
		j, published := s.resumeGuest(g, id, in.Path)
		if published {
			respond(w, object{"state": "done", "id": id})
			return
		}
		s.ensurePart(g.drive, j)
		run(s.db, "UPDATE guest_jobs SET touched=? WHERE id=?", now(), j.ID)
		if newUpload {
			s.Logger().Info("Upload started", "upload", logID(id), "actor", "guest", "bytes", j.Size, "chunks", j.count())
		} else {
			s.Logger().Info("Upload resumed", "upload", logID(id), "actor", "guest", "bytes", j.Size)
		}
		respond(w, s.status(j))
	})
}

// Call under mu after checking the submission secret. Retry the same
// publication journal on start, finish or cancellation after interruption.
func (s *Server) resumeGuest(g guestTarget, id, destination string) (job, bool) {
	j := s.load(id)
	require(j.Policy == "guest" && j.Volume == g.drive.ID && j.Path == destination && j.UID == g.link.owner.ID, 409, "Shared folder changed")
	if j.State == "publishing" {
		s.recoverOne(g.drive, j)
		if s.exists("SELECT 1 FROM guest_jobs WHERE id=? AND done=?", id, guestPublished) {
			return job{}, true
		}
		j = s.load(id)
	}
	require(j.State == "active", 409, "Upload no longer available")
	return j, false
}

func (s *Server) guestReceiptPublished(r *http.Request, g guestTarget) bool {
	var state int
	check(s.db.QueryRow("SELECT done FROM guest_jobs WHERE id=? AND share=? AND secret=?", r.PathValue("id"), g.link.id, guestSecret(r)).Scan(&state))
	require(state != guestCancelled, 409, "Upload cancelled")
	return state == guestPublished
}

func (s *Server) guestJob(r *http.Request, g guestTarget) (job, bool) {
	if s.guestReceiptPublished(r, g) {
		return job{}, true
	}
	j := s.load(r.PathValue("id"))
	require(j.UID == g.link.owner.ID && j.Volume == g.drive.ID && j.Policy == "guest" && j.State == "active", 404, "Upload unavailable")
	require(g.destination(r) == j.Path, 409, "Shared folder changed. Retry the upload.")
	return j, false
}

// Direct submissions count against the recipient's bandwidth and the
// owner's storage quota. Public uploads retain the owner's server limit.
func (s *Server) sharedUploadBody(w http.ResponseWriter, r *http.Request, g guestTarget) (*pacedBody, func()) {
	if g.link.direct != 0 {
		return s.accountUpload(w, r, s.current(r).ID)
	}
	b := s.limits(g.link.owner.ID).up.admin.upload(w, r)
	return b, func() { b.up.streams.Add(-1) }
}

func (s *Server) accountUpload(w http.ResponseWriter, r *http.Request, uid string) (*pacedBody, func()) {
	require(uid != "", 401, "Sign in required")
	b := s.limits(uid).up.upload(w, r)
	start := time.Now()
	return b, func() {
		b.up.streams.Add(-1)
		if b.bytes > 0 {
			transferUsage(s.db, uid, b.bytes, 0, max(1, time.Since(start).Milliseconds()), 0, 0, 0)
		}
	}
}

func (s *Server) guestPart(w http.ResponseWriter, r *http.Request, g guestTarget) {
	b, doneReading := s.sharedUploadBody(w, r, g)
	defer doneReading()
	lock := s.lockFor(r.PathValue("id"))
	lock.RLock()
	defer lock.RUnlock()
	j, done := s.guestJob(r, g)
	if done {
		respond(w, true)
		return
	}
	n, err := strconv.Atoi(r.PathValue("index"))
	require(err == nil && n >= 0 && n < j.count(), 400, "Invalid chunk")
	logUploadChunk(w, j, n)
	s.checkReservation(r.Context(), g.link.owner, g.drive, j)
	s.writeChunk(b, g.drive, j, n, func() {
		s.withSharedUpload(w, r, func(fresh guestTarget) {
			s.guestJob(r, fresh)
			s.checkReservation(r.Context(), fresh.link.owner, fresh.drive, j)
		})
	}, func(db *sql.Tx) {
		run(db, "UPDATE guest_jobs SET touched=? WHERE id=?", now(), j.ID)
	})
	respond(w, true)
}

func (s *Server) guestFinish(w http.ResponseWriter, r *http.Request, g guestTarget) {
	defer s.verifications.acquire(r.Context())()
	lock := s.lockFor(r.PathValue("id"))
	lock.Lock()
	defer lock.Unlock()
	j, done := func() (job, bool) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.guestReceiptPublished(r, g) {
			return job{}, true
		}
		return s.resumeGuest(g, r.PathValue("id"), g.destination(r))
	}()
	if done {
		respond(w, object{"state": "done"})
		return
	}
	status := s.status(j)
	if len(status["missing"].([]int)) > 0 {
		respond(w, status)
		return
	}
	var hashes string
	check(s.db.QueryRow("SELECT hashes FROM uploads WHERE id=?", j.ID).Scan(&hashes))
	part, e := g.drive.Root.Open(j.part())
	check(e)
	defer part.Close()
	st, e := part.Stat()
	check(e)
	require(st.Mode().IsRegular(), 409, "Invalid staging file")
	bad := s.verifyUpload(r.Context(), j, part, hashes)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.withSharedUpload(w, r, func(fresh guestTarget) {
		s.guestJob(r, fresh)
		if s.repairParts(fresh.drive, j, st, bad) {
			respond(w, s.status(j))
			return
		}
		s.admitUpload(r.Context(), fresh.link.owner, fresh.drive, j.Size, j.ID)
		s.publishGuest(fresh.drive, j, j.Destination, st, "active")
		respond(w, object{"state": "done"})
	})
}

// The browser can lose the entire start response. Cancel by share and
// secret, including before the start arrives. Legacy callers also supply an ID.
func (s *Server) guestCancel(w http.ResponseWriter, r *http.Request, _ guestTarget) {
	secret, expected := guestSecret(r), r.PathValue("id")
	s.mu.Lock()
	defer s.mu.Unlock()
	s.withSharedUpload(w, r, func(g guestTarget) {
		dest := g.destination(r)
		var id string
		var state int
		err := s.db.QueryRow("SELECT id,done FROM guest_jobs WHERE share=? AND secret=?", g.link.id, secret).Scan(&id, &state)
		if err == sql.ErrNoRows && expected == "" {
			// Bound anonymous receipts for starts we have never seen.
			var count int
			check(s.db.QueryRow("SELECT count(*) FROM guest_jobs WHERE share=? AND manifest=''", g.link.id).Scan(&count))
			require(count < 100, 429, "Too many pending cancellations")
			run(s.db, "INSERT INTO guest_jobs(id,share,secret,manifest,touched,done) VALUES(?,?,?,'',?,?)", token(), g.link.id, secret, now(), guestCancelled)
			respond(w, object{"state": "cancelled"})
			return
		}
		check(err)
		require(expected == "" || id == expected, 404, "Upload unavailable")
		if state == guestPending {
			if _, published := s.resumeGuest(g, id, dest); published {
				state = guestPublished
			} else {
				s.tx(func(t *sql.Tx) {
					run(t, "UPDATE uploads SET state='abandoned' WHERE id=?", id)
					run(t, "UPDATE guest_jobs SET done=?,touched=? WHERE id=?", guestCancelled, now(), id)
				})
				s.cleanupAbandoned(map[string]*os.Root{id: g.drive.Root})
				s.Logger().Info("Upload cancelled", "upload", logID(id), "actor", "guest")
			}
		}
		if expected != "" {
			require(state != guestPublished, 409, "Upload already completed")
			respond(w, true)
			return
		}
		if state == guestPublished {
			respond(w, object{"state": "done"})
			return
		}
		respond(w, object{"state": "cancelled"})
	})
}

func (s *Server) expireGuestJobs() {
	for _, id := range s.textColumn(`SELECT id FROM guest_jobs WHERE touched<? OR (NOT EXISTS(SELECT 1 FROM shares WHERE shares.id=guest_jobs.share) AND NOT EXISTS(SELECT 1 FROM direct_shares WHERE direct_shares.id=guest_jobs.share))`, now()-86400) {
		lock := s.lockFor(id)
		if !lock.TryLock() {
			continue
		}
		func() {
			defer lock.Unlock()
			s.mu.Lock()
			defer s.mu.Unlock()
			s.tx(func(t *sql.Tx) {
				res := run(t, `DELETE FROM guest_jobs WHERE id=? AND (touched<? OR (NOT EXISTS(SELECT 1 FROM shares WHERE shares.id=guest_jobs.share) AND NOT EXISTS(SELECT 1 FROM direct_shares WHERE direct_shares.id=guest_jobs.share)))`, id, now()-86400)
				if n, _ := res.RowsAffected(); n != 0 {
					run(t, "UPDATE uploads SET state='abandoned' WHERE id=? AND policy='guest' AND state='active'", id)
				}
			})
		}()
	}
}
