package server

import (
	"database/sql"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"strings"
)

// A public link isn't a resume credential. Multiple strangers may have it.
// Use an independent random per-submission secret and keep an expiring
// receipt so retrying a lost response never publishes a second copy.
func guestSecret(r *http.Request) string {
	secret := r.Header.Get("X-Lunaris-Resume")
	_, e := hex.DecodeString(secret)
	require(len(secret) == 48 && e == nil, 400, "Invalid upload key")
	return digest(secret)
}

func (s *Server) guestTransferRoutes() {
	const base = "/api/v1/public/{token}/uploads"
	route := func(pattern string, fn func(http.ResponseWriter, *http.Request, guestTarget)) {
		s.entryRoute(pattern, func(w http.ResponseWriter, r *http.Request) {
			s.rootsMu.RLock()
			defer s.rootsMu.RUnlock()
			s.withGuest(w, r, guestWrite, func(g guestTarget) {
				require(g.info.IsDir(), 400, "Select a shared folder")
				fn(w, r, g)
			})
		})
	}
	route("POST "+base, s.guestStart)
	route("PUT "+base+"/{id}/{index}", s.guestPart)
	route("POST "+base+"/{id}/finish", s.guestFinish)
	route("DELETE "+base+"/{id}", s.guestCancel)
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
	s.withGuest(w, r, guestWrite, func(g guestTarget) {
		in.Path = g.destination(r)
		key := hashManifest(fmt.Sprintf("%s:%d:", in.Path, in.Size), hashes)
		var id, stored string
		var done bool
		err := s.db.QueryRow("SELECT id,manifest,done FROM guest_jobs WHERE share=? AND secret=?", g.link.id, secret).Scan(&id, &stored, &done)
		if err == sql.ErrNoRows {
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
			require(stored == key, 409, "Select the original file and destination")
			if done {
				respond(w, object{"state": "done", "id": id})
				return
			}
		}
		j := s.load(id)
		require(j.Policy == "guest" && j.Volume == g.drive.ID && j.Path == in.Path && j.UID == g.link.owner.ID, 409, "Shared folder changed")
		if j.State == "publishing" {
			s.recoverOne(g.drive, j)
			if s.exists("SELECT 1 FROM guest_jobs WHERE id=? AND done=1", j.ID) {
				respond(w, object{"state": "done", "id": id})
				return
			}
			j = s.load(id)
		}
		require(j.State == "active", 409, "Upload no longer available")
		s.ensurePart(g.drive, j)
		run(s.db, "UPDATE guest_jobs SET touched=? WHERE id=?", now(), j.ID)
		respond(w, s.status(j))
	})
}

func (s *Server) guestJob(r *http.Request, g guestTarget) (job, bool) {
	id := r.PathValue("id")
	var done bool
	check(s.db.QueryRow("SELECT done FROM guest_jobs WHERE id=? AND share=? AND secret=?", id, g.link.id, guestSecret(r)).Scan(&done))
	if done {
		return job{}, true
	}
	j := s.load(id)
	require(j.UID == g.link.owner.ID && j.Volume == g.drive.ID && j.Policy == "guest" && j.State == "active", 404, "Upload unavailable")
	require(g.destination(r) == j.Path, 409, "Shared folder changed. Retry the upload.")
	return j, false
}

func (s *Server) guestPart(w http.ResponseWriter, r *http.Request, g guestTarget) {
	b := s.limits(g.link.owner.ID).up.admin.upload(w, r)
	defer b.up.streams.Add(-1)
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
	s.checkReservation(r.Context(), g.link.owner, g.drive, j)
	s.writeChunk(w, r, g.drive, j, n, func() {
		s.withGuest(w, r, guestWrite, func(fresh guestTarget) {
			s.guestJob(r, fresh)
			s.checkReservation(r.Context(), fresh.link.owner, fresh.drive, j)
			run(s.db, "UPDATE guest_jobs SET touched=? WHERE id=?", now(), j.ID)
		})
	})
}

func (s *Server) guestFinish(w http.ResponseWriter, r *http.Request, g guestTarget) {
	lock := s.lockFor(r.PathValue("id"))
	lock.Lock()
	defer lock.Unlock()
	j, done := s.guestJob(r, g)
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
	bad := j.verify(r.Context(), part, hashes)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.withGuest(w, r, guestWrite, func(fresh guestTarget) {
		s.guestJob(r, fresh)
		if s.repairParts(fresh.drive, j, st, bad) {
			respond(w, s.status(j))
			return
		}
		s.admitUpload(r.Context(), fresh.link.owner, fresh.drive, j.Size, j.ID)
		s.publishGuest(fresh.drive, j, j.Destination, st, "active")
		s.recordVisit(fresh.link.id, 0, 0, 1)
		respond(w, object{"state": "done"})
	})
}

func (s *Server) guestCancel(w http.ResponseWriter, r *http.Request, g guestTarget) {
	lock := s.lockFor(r.PathValue("id"))
	lock.Lock()
	defer lock.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	j, done := s.guestJob(r, g)
	require(!done, 409, "Upload already completed")
	removePart(g.drive, j)
	s.tx(func(t *sql.Tx) {
		run(t, "DELETE FROM uploads WHERE id=?", j.ID)
		run(t, "DELETE FROM guest_jobs WHERE id=?", j.ID)
	})
	respond(w, true)
}

func (s *Server) expireGuestJobs() {
	for _, id := range s.textColumn(`SELECT id FROM guest_jobs WHERE touched<? OR NOT EXISTS(SELECT 1 FROM shares WHERE shares.id=guest_jobs.share)`, now()-86400) {
		lock := s.lockFor(id)
		if !lock.TryLock() {
			continue
		}
		func() {
			defer lock.Unlock()
			s.mu.Lock()
			defer s.mu.Unlock()
			s.tx(func(t *sql.Tx) {
				res := run(t, `DELETE FROM guest_jobs WHERE id=? AND (touched<? OR NOT EXISTS(SELECT 1 FROM shares WHERE shares.id=guest_jobs.share))`, id, now()-86400)
				if n, _ := res.RowsAffected(); n != 0 {
					run(t, "UPDATE uploads SET state='abandoned' WHERE id=? AND policy='guest' AND state='active'", id)
				}
			})
		}()
	}
}
