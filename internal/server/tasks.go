package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"slices"
	"sync"
	"time"
)

type taskQueue struct {
	wake     chan struct{}
	shutdown context.CancelFunc
	mu       sync.Mutex
	ctx      context.Context
	active   map[string]context.CancelFunc
}
type taskRequest struct {
	Operation operation
	File      string
	Extract   *extraction
}
type taskPlan struct {
	taskRequest
	Identities []string
	Warnings   []string
}
type work struct {
	s           *Server
	id, uid     string
	plan        taskPlan
	home        *homeProgress
	done, total int
	bytes       int64
	last        time.Time
}

func (s *Server) taskRoutes() {
	s.storageRoute("POST /api/v1/jobs", s.submitTask)
	s.route("GET /api/v1/jobs", s.listTasks)
	s.route("POST /api/v1/jobs/{id}", s.changeTask)
	s.storageRoute("GET /api/v1/jobs/{id}/archive", s.downloadBundle)
}

// Never interpolate a worker error, path or job specification into the
// cross-account view. Unrecognized failures must also be safe to disclose.
func adminJobFailure(reason string) string {
	switch reason {
	case "Permission denied", "Folder permission denied", "Destination permission denied", "Folder contains restricted paths", "List permission required", "Read access required":
		return "Access denied. Check the owner's drive and folder permissions and the server's file access."
	case "Account no longer active":
		return "The owner's account is inactive. Check the account and sign-in settings."
	case "Storage limit exceeded":
		return "Account storage limit reached. Review the owner's usage and reserved space."
	case "Volume quota exceeded", "Drive free-space reserve reached", "Drive file limit reached", "File outside destination size limits":
		return "A drive limit blocked the job. Check drive usage and upload rules."
	case "Insufficient space on the server data disk", "Server storage is full":
		return "The server ran out of usable space. Check free space and disk quotas."
	case "Server storage is read-only", "Storage disconnected", "Personal storage unavailable":
		return "Storage is unavailable for this job. Check the server's storage mounts and permissions."
	case "Not found":
		return "A required file or folder was unavailable. Ask the owner to check the selection."
	case "Destination exists. Resolve the name conflict first.", "Name already in use", "Destination exists", "Already exists":
		return "A name is already in use. Ask the owner to resolve the conflict at the destination."
	case "Source changed. Review the selection again.", "Source changed. Select the files again.", "Source file changed", "Archive changed", "Archive changed. Reopen it.", "File changed. Original kept.", "Item changed. Original kept.":
		return "The source changed. Ask the owner to review the files and start a new job."
	case "Sharing changed. Review the selection again.", "This folder is now shared. Reopen the archive to review access.", "Move would expose a restricted path":
		return "Sharing rules blocked the job. Review access with the owner before trying again."
	case "Copy verification failed. Original kept.", "Copy incomplete. Original kept.", "Copy changed. Original kept.":
		return "The server could not verify the copy. Check storage health and ask the owner to inspect the destination."
	case "Damaged or unsupported archive", "Unsafe archive entry", "Archive exceeds safe expansion limits", "Too many archive entries", "Select fewer files to archive":
		return "The archive failed a format or safety check. Ask the owner to review the archive and selection."
	case "Server restarted. Check the destination before retrying.":
		return "A server restart interrupted the job. Ask the owner to check for partial changes before retrying."
	default:
		return "The server could not complete the job. Check the server logs at the time of failure and ask the owner to review Transfers."
	}
}

func (s *Server) listTasks(w http.ResponseWriter, r *http.Request, u user) {
	const fields = `j.id,j.kind,j.state,j.created,j.updated,j.done,j.total,j.bytes`
	if r.URL.Query().Has("admin") {
		require(u.Admin, 403, "Administrator required")
		rows := s.rows("SELECT " + fields + `,u.name owner,
 CASE WHEN j.kind='private-storage' THEN j.label END label,
 j.error,
 CASE WHEN j.kind='private-storage' THEN j.spec END progress
 FROM background_jobs j JOIN users u ON u.id=j.uid
 ORDER BY j.state='running' DESC,j.state='queued' DESC,j.updated DESC,j.rowid DESC LIMIT 100`)
		for _, row := range rows {
			if row["kind"] == homeJobKind {
				var p homeProgress
				check(json.Unmarshal([]byte(row["progress"].(string)), &p))
				row["phase"], row["size"], row["verified"] = p.Phase, p.Size, p.Verified
			} else {
				if row["state"] == "failed" {
					reason, _ := row["error"].(string)
					row["failure"] = adminJobFailure(reason)
				}
				delete(row, "label")
				delete(row, "error")
			}
			delete(row, "progress")
		}
		respond(w, rows)
		return
	}
	// The label names the first selection, which can already be complete.
	// Show the owner the first unconfirmed item without returning the plan.
	respond(w, s.rows("SELECT "+fields+`,j.label,j.error,
 CASE WHEN j.state='failed' AND j.total>1 AND j.kind IN ('move','copy','delete')
 THEN json_extract(j.spec,'$.Operation.Paths[' || j.done || ']') END stoppedAt
 FROM background_jobs j WHERE j.uid=? AND j.kind<>'private-storage'
 ORDER BY j.state IN ('running','queued') DESC,j.updated DESC,j.rowid DESC LIMIT 100`, u.ID))
}
func (s *Server) submitTask(w http.ResponseWriter, r *http.Request, u user) {
	require(u.device == nil, 403, "Sign in to run server jobs")
	var plan taskPlan
	decode(r, &plan.taskRequest)
	op := &plan.Operation
	total := len(op.Paths)
	var label string
	if in := plan.Extract; in != nil {
		require(op.Op == "" && safeName(in.Name) && len(in.Entries) > 0 && len(in.Entries) <= maxMembers, 400, "Choose entries and a folder name")
		v, p, st := s.linkedItem(u, plan.File, List|Read)
		require(st.Mode().IsRegular() && in.Version == digest(p+"\x00"+linkIdentity(st)), 409, "Archive changed. Review it again.")
		require(v.permits(parent(p), Write|List), 403, "Permission denied")
		*op = operation{Op: "extract", Volume: v.ID}
		total = 1
		label = in.Name
	} else {
		validateOp(*op)
		require(!op.NewFolder, 400, "Create the folder first")
		label = op.Paths[0]
		switch op.Op {
		case "archive":
			archiveType(op.Format)
			v := s.access(u, op.Volume, List|Read)
			for _, p := range op.Paths {
				plan.Identities = append(plan.Identities, stamp(v.inspect(p, false)))
			}
			label = s.archiveFilename(op.Format)
			total = 1
		case "move", "copy", "delete":
			rights, cross := operationRights(*op)
			v := s.access(u, op.Volume, rights|List)
			to := v
			if cross {
				to = s.access(u, op.ToVolume, Write|List)
			}
			review := s.mutationPlan(r.Context(), u, v, to, *op)
			require(review.Proof == op.Proof && len(review.Conflicts) == 0 && len(op.Decisions) == 0, 409, "Review the current selection and resolve name conflicts first.")
			plan.Warnings = review.Warnings
			for _, p := range op.Paths {
				plan.Identities = append(plan.Identities, stamp(v.inspect(p, false)))
			}
		default:
			fail(400, "Unknown background operation")
		}
	}
	spec := jsonText(plan)
	id := token()
	s.tx(func(t *sql.Tx) {
		result, e := t.Exec(`INSERT INTO background_jobs(id,uid,kind,label,spec,state,created,updated,total)
 SELECT ?,?,?,?,?,'queued',?,?,? WHERE (SELECT count(*) FROM background_jobs WHERE uid=? AND state IN('running','queued'))<16`, id, u.ID, op.Op, label, spec, now(), now(), total, u.ID)
		check(e)
		n, e := result.RowsAffected()
		check(e)
		require(n > 0, 429, "Wait for an existing server job to finish.")
	})
	signalIndex(s.tasks.wake)
	respond(w, object{"id": id})
}
func (s *Server) changeTask(w http.ResponseWriter, r *http.Request, u user) {
	var in struct{ Action string }
	decode(r, &in)
	id := r.PathValue("id")
	q := &s.tasks
	q.mu.Lock()
	defer q.mu.Unlock()
	var kind, state, uid string
	check(s.db.QueryRow("SELECT kind,state,uid FROM background_jobs WHERE id=? AND (uid=? OR ?)", id, u.ID, u.Admin).Scan(&kind, &state, &uid))
	if kind == homeJobKind {
		require(u.Admin, 403, "Administrator required")
		require(in.Action != "retry", 409, "Review the storage location again before restarting a move.")
	}
	switch in.Action {
	case "cancel":
		require(state == "running" || state == "queued", 409, "Job already finished")
		if cancel := q.active[id]; cancel != nil {
			cancel()
		} else {
			require(state == "queued", 409, "Job is finishing")
			run(s.db, "UPDATE background_jobs SET state='cancelled',updated=? WHERE id=?", now(), id)
		}
	case "retry":
		require(uid == u.ID, 403, "Only the owner can retry a job")
		require(state == "failed" || state == "cancelled", 409, "Job cannot be retried")
		run(s.db, "UPDATE background_jobs SET state='queued',error='',bytes=0,updated=? WHERE id=?", now(), id)
		signalIndex(q.wake)
	case "dismiss":
		require((uid == u.ID || kind == homeJobKind) && state != "running" && state != "queued", 409, "Finish the job first")
		if kind == "archive" {
			s.removeBundle(id)
		}
		run(s.db, "DELETE FROM background_jobs WHERE id=?", id)
	default:
		fail(400, "Choose cancel, retry or dismiss")
	}
	respond(w, true)
}
func (s *Server) startTasks() {
	q := &s.tasks
	ctx, cancel := context.WithCancel(context.Background())
	q.ctx, q.shutdown = ctx, cancel
	q.active = make(map[string]context.CancelFunc)
	q.wake = make(chan struct{}, 1)
	// Private locations and the cleanup phase commit in one transaction.
	// A crash after that point can leave an extra original, never a partial move.
	run(s.db, `UPDATE background_jobs SET state='done',updated=? WHERE kind='private-storage' AND state='running' AND json_extract(spec,'$.phase')='cleanup'`, now())
	run(s.db, `UPDATE background_jobs SET state='failed',error='Server restarted before the move finished. Review the location and start again.',updated=? WHERE kind='private-storage' AND state='running'`, now())
	// A crash can occur between publishing a file and recording progress.
	// Never replay that step automatically.
	run(s.db, `UPDATE background_jobs SET state='failed',error='Server restarted. Check the destination before retrying.',updated=? WHERE state='running'`, now())
	signalIndex(q.wake)
	s.wg.Go(func() {
		tick := time.NewTicker(time.Minute)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-q.wake:
			case <-tick.C:
			}
			func() {
				defer func() {
					if e := recover(); e != nil {
						log.Println("server job:", e)
					}
				}()
				s.expireTasks()
				s.pruneBundles()
				for ctx.Err() == nil && s.runTask(ctx) {
				}
			}()
		}
	})
}
func (s *Server) expireTasks() {
	q := &s.tasks
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, id := range s.textColumn("SELECT id FROM background_jobs WHERE kind='archive' AND state='done' AND updated<=?", now()-86400) {
		s.removeBundle(id)
	}
	run(s.db, `DELETE FROM background_jobs WHERE (state IN ('cancelled','failed','done') AND updated<=?) OR (kind='archive' AND state='done' AND updated<=?)`, now()-7*86400, now()-86400)
}
func (s *Server) runTask(parent context.Context) bool {
	q := &s.tasks
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	j := &work{s: s}
	var raw string
	func() {
		q.mu.Lock()
		defer q.mu.Unlock()
		err := s.db.QueryRow("SELECT id,uid,spec,done,total,bytes FROM background_jobs WHERE state='queued' ORDER BY updated,rowid LIMIT 1").Scan(&j.id, &j.uid, &raw, &j.done, &j.total, &j.bytes)
		if err == sql.ErrNoRows {
			return
		}
		check(err)
		run(s.db, "UPDATE background_jobs SET state='running',updated=? WHERE id=?", now(), j.id)
		q.active[j.id] = cancel
	}()
	if j.id == "" {
		return false
	}
	state, msg := "done", ""
	func() {
		defer func() {
			if e := recover(); e != nil {
				state = "failed"
				msg = asFault(e).Message
				if ctx.Err() != nil {
					state = "cancelled"
					msg = ""
				}
			}
		}()
		check(json.Unmarshal([]byte(raw), &j.plan))
		s.rootsMu.RLock()
		defer s.rootsMu.RUnlock()
		u := j.owner()
		u.home = s.openHome(u.ID)
		if u.home != nil {
			defer u.home.Root.Close()
		}
		ctx = context.WithValue(ctx, progressKey{}, j)
		switch j.plan.Operation.Op {
		case "archive":
			j.prepareBundle(ctx, u)
		case "extract":
			s.unpack(ctx, u, j.plan.File, j.plan.Extract, j.owner)
		default:
			j.mutations(ctx, u)
		}
		j.done = j.total
	}()
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.active, j.id)
	run(s.db, "UPDATE background_jobs SET state=?,error=?,done=?,bytes=?,updated=? WHERE id=?", state, msg, j.done, j.bytes, now(), j.id)
	return true
}
func (j *work) owner() user {
	var u user
	e := j.s.db.QueryRow("SELECT id,name,admin,subject IS NOT NULL FROM users WHERE id=? AND disabled=0 AND (?=0 OR subject IS NOT NULL)", j.uid, j.s.settings.Load().OIDC.Only).Scan(&u.ID, &u.Name, &u.Admin, &u.OIDC)
	require(!errors.Is(e, sql.ErrNoRows), 403, "Account no longer active")
	check(e)
	return u
}
func (j *work) mutations(ctx context.Context, initial user) {
	s := j.s
	op := j.plan.Operation
	rights, cross := operationRights(op)
	defer s.refreshIndex(op.Volume)
	if cross {
		defer s.refreshIndex(op.ToVolume)
	}
	for i := j.done; i < len(op.Paths); i++ {
		p := op.Paths[i]
		func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			check(ctx.Err())
			u := j.owner()
			u.home = initial.home
			v := s.access(u, op.Volume, rights|List)
			to := v
			if cross {
				to = s.access(u, op.ToVolume, Write|List)
			}
			require(stamp(v.inspect(p, false)) == j.plan.Identities[i], 409, "Source changed. Review the selection again.")
			one := op
			one.Paths = []string{p}
			review := s.mutationPlan(ctx, u, v, to, one)
			require(len(review.Conflicts) == 0, 409, "Destination exists. Resolve the name conflict first.")
			for _, warning := range review.Warnings {
				require(slices.Contains(j.plan.Warnings, warning), 409, "Sharing changed. Review the selection again.")
			}
			dst := destinationFor(op, p)
			if cross {
				s.crossDrive(ctx, u, v, to, p, dst, op.Op == "move")
			} else {
				s.mutateOne(ctx, u, v, op.Op, p, dst, false)
			}
			j.done = i + 1
			j.progress()
		}()
	}
}

type progressKey struct{}
type progressReader struct {
	ctx context.Context
	r   io.Reader
}

func (p progressReader) Read(data []byte) (int, error) {
	if err := p.ctx.Err(); err != nil {
		return 0, err
	}
	n, e := p.r.Read(data)
	if j, _ := p.ctx.Value(progressKey{}).(*work); j != nil {
		j.add(n)
	}
	return n, e
}
func (j *work) add(n int) {
	if j.home != nil && j.home.Phase == "verifying" {
		j.home.Verified += int64(n)
	} else {
		j.bytes += int64(n)
	}
	if time.Since(j.last) > time.Second {
		j.progress()
	}
}
func (j *work) progress() {
	j.last = time.Now()
	if j.home != nil {
		j.saveHomeProgress(j.s.db)
		return
	}
	run(j.s.db, "UPDATE background_jobs SET done=?,bytes=?,updated=? WHERE id=?", j.done, j.bytes, now(), j.id)
}
