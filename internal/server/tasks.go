package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"sync"
	"time"
)

type taskQueue struct {
	wake      chan struct{}
	shutdown  context.CancelFunc
	mu        sync.Mutex
	ctx       context.Context
	active    map[string]context.CancelFunc
	running   map[string]*taskSlot
	waiting   map[string]string
	snapshots map[string]bool // protected by Server.mu
}
type taskRequest struct {
	Operation operation
	File      string
	Extract   *extraction
}
type taskPlan struct {
	taskRequest
	Identities                     []string
	Warnings                       []string
	Choices                        map[int]string
	Replacements                   map[int]string
	RetainedSource, RetainedTarget bool
	ArchivePath                    string
	Restore                        []string
	Small                          bool
	Result                         taskResult
}

// Only the server populates this part of the persisted plan. Retain the
// completed prefix of a failed batch so retry can offer one complete Undo.
type taskResult struct {
	Target  string     `json:"target"`
	Undo    string     `json:"undo"`
	Skipped int        `json:"skipped"`
	Reused  int64      `json:"reused,omitempty"`
	Steps   []reversal `json:"steps,omitempty"`
	Group   string     `json:"group,omitempty"`
}
type work struct {
	s             *Server
	id, uid       string
	plan          taskPlan
	home          *homeProgress
	done, total   int
	bytes         int64
	last, started time.Time
	stats         taskProgress
	target, undo  string
	skipped       int
	recheck       func()
	published     string
	publishing    bool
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
	case davLockedMessage:
		return davLockedMessage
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
	case changedStage, "Copy verification failed. Original kept.", "Copy incomplete. Original kept.", "Copy changed. Original kept.":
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
 CASE WHEN j.kind='private-storage' THEN j.spec END progress,
 json_extract(j.spec,'$.Result.reused') AS reused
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
		respond(w, s.withTaskProgress(rows))
		return
	}
	// The label names the first selection, which can already be complete.
	// Show the owner the first unconfirmed item without returning the plan.
	rows := s.rows("SELECT "+fields+`,j.label,j.error,
 CASE WHEN j.kind IN ('restore','purge') THEN json_extract(j.spec,'$.Operation.Volume') END AS historyVolume,
 json_extract(j.spec,'$.Result.target') AS target,
 json_extract(j.spec,'$.Result.skipped') AS skipped,
 json_extract(j.spec,'$.Result.reused') AS reused,
 (SELECT id FROM undo_steps WHERE id=json_extract(j.spec,'$.Result.undo') AND uid=j.uid AND expires>unixepoch() LIMIT 1) AS undo,
 CASE WHEN j.state='failed' AND j.total>1 AND j.kind IN ('move','copy','delete')
 THEN json_extract(j.spec,'$.Operation.Paths[' || j.done || ']') END stoppedAt
 FROM background_jobs j WHERE j.uid=? AND j.kind<>'private-storage'
 ORDER BY j.state IN ('running','queued') DESC,j.updated DESC,j.rowid DESC LIMIT 100`, u.ID)
	respond(w, s.withTaskProgress(rows))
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
		plan.ArchivePath = p
		*op = operation{Op: "extract", Volume: v.ID}
		total = 1
		label = in.Name
	} else {
		validateOp(*op)
		plan.Identities = make([]string, total)
		label = op.Paths[0]
		switch op.Op {
		case "archive":
			require(!op.NewFolder, 400, "Invalid archive operation")
			archiveType(op.Format)
			v := s.access(u, op.Volume, List|Read)
			for i, p := range op.Paths {
				plan.Identities[i] = stamp(v.inspect(p, false))
			}
			label = s.archiveFilename(op.Format)
			total = 1
		case "move", "copy", "delete":
			rights, cross := operationRights(*op)
			v := s.access(u, op.Volume, rights)
			to := v
			if cross {
				to = s.access(u, op.ToVolume, Write)
			}
			review := s.mutationPlan(r.Context(), u, v, to, *op)
			choices, conflicts := review.resolve(*op)
			require(!op.NewFolder || len(choices) == 0, 409, "Resolve duplicate names before grouping")
			plan.Choices, plan.Replacements = choices, map[int]string{}
			plan.Warnings = review.Warnings
			plan.RetainedSource, plan.RetainedTarget = v.Retention > 0, to.Retention > 0
			plan.Small = len(op.Paths) <= 32
			var cost int64
			for i, p := range op.Paths {
				if choices[i] == "skip" {
					continue
				}
				st := v.inspect(p, false)
				if op.Op != "copy" {
					s.guardDAV(v, p, st.IsDir())
				}
				plan.Identities[i] = stamp(st)
				if choices[i] == "replace" {
					s.guardDAV(to, destinationFor(*op, p), false)
					plan.Replacements[i] = conflicts[i].identity
					cost += conflicts[i].Existing.Size
				}
				if op.Op == "copy" || cross || linkCount(st) > 1 {
					cost += st.Size()
				}
				plan.Small = plan.Small && cost >= 0 && cost <= smallJobBytes && smallSource(v, p, st, *op)
			}
		default:
			fail(400, "Unknown background operation")
		}
	}
	id := s.enqueueTask(u.ID, plan, label, total, "")
	respond(w, object{"id": id})
}

func (s *Server) enqueueTask(uid string, plan taskPlan, label string, total int, undo string) string {
	return s.enqueueWithItems(uid, plan, label, total, undo, nil)
}

func (s *Server) enqueueWithItems(uid string, plan taskPlan, label string, total int, undo string, items []string) string {
	spec := jsonText(plan)
	id := token()
	s.tx(func(t *sql.Tx) {
		if undo != "" {
			require(rowsAffected(run(t, "DELETE FROM undo_steps WHERE uid=? AND id=? AND expires>?", uid, undo, now())) == int64(total), 409, "Undo has expired or was already used")
		}
		result := run(t, `INSERT INTO background_jobs(id,uid,kind,label,spec,state,created,updated,total)
 SELECT ?,?,?,?,?,'queued',?,?,? WHERE (SELECT count(*) FROM background_jobs WHERE uid=? AND state IN('running','queued'))<16`, id, uid, plan.Operation.Op, label, spec, now(), now(), total, uid)
		require(rowsAffected(result) > 0, 429, "Wait for an existing server job to finish.")
		run(t, "INSERT INTO job_recovery(job) VALUES(?)", id)
		if len(items) != 0 {
			run(t, "INSERT INTO history_job_items(job,position,id) SELECT ?,key,value FROM json_each(?)", id, jsonText(items))
		}
	})
	signalIndex(s.tasks.wake)
	return id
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
			// A crash immediately after acknowledging Cancel must not turn
			// the request into a shutdown that resumes the work.
			run(s.db, "UPDATE job_recovery SET cancelled=1 WHERE job=?", id)
			cancel()
		} else {
			require(state == "queued", 409, "Job is finishing")
			run(s.db, "UPDATE background_jobs SET state='cancelled',updated=? WHERE id=?", now(), id)
			s.Logger().Info("Server job", "job", logID(id), "kind", kind, "state", "cancelled", "actor", logID(u.ID))
			signalIndex(q.wake)
		}
	case "retry":
		require(uid == u.ID, 403, "Only the owner can retry a job")
		require(state == "failed" || state == "cancelled", 409, "Job cannot be retried")
		s.tx(func(t *sql.Tx) {
			result := run(t, `UPDATE background_jobs SET state='queued',error='',bytes=0,updated=? WHERE id=?
 AND (SELECT count(*) FROM background_jobs WHERE uid=? AND state IN ('queued','running'))<16`, now(), id, uid)
			require(rowsAffected(result) == 1, 429, "Wait for an existing server job to finish.")
			run(t, "INSERT OR REPLACE INTO job_recovery(job) VALUES(?)", id)
			run(t, "UPDATE history_job_items SET error='' WHERE job=? AND error<>''", id)
		})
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
	q.running = make(map[string]*taskSlot)
	q.waiting = make(map[string]string)
	q.wake = make(chan struct{}, 1)
	// Private locations and the cleanup phase commit in one transaction.
	// A crash after that point can leave an extra original, never a partial move.
	run(s.db, `UPDATE background_jobs SET state='done',updated=? WHERE kind='private-storage' AND state='running' AND json_extract(spec,'$.phase')='cleanup'`, now())
	run(s.db, `UPDATE background_jobs SET state='failed',error='Server restarted before the move finished. Review the location and start again.',updated=? WHERE kind='private-storage' AND state='running'`, now())
	s.recoverTasks()
	s.pruneBundles()
	s.expireTasks()
	signalIndex(q.wake)
	s.wg.Go(func() {
		tick := time.NewTicker(time.Minute)
		defer tick.Stop()
		for {
			maintenance := false
			select {
			case <-ctx.Done():
				return
			case <-q.wake:
			case <-tick.C:
				maintenance = true
			}
			func() {
				defer func() {
					if e := recover(); e != nil {
						s.Logger().Error("Job scheduler failed", "reason", logReason(e))
					}
				}()
				if maintenance {
					s.expireTasks()
					s.pruneBundles()
				}
				s.dispatchTasks(ctx)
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
func (j *work) logState(state string, failure any) {
	kind := j.plan.Operation.Op
	if j.home != nil {
		kind = homeJobKind
	}
	level := slog.LevelInfo
	args := []any{"job", logID(j.id), "kind", kind, "state", state, "actor", logID(j.uid), "done", j.done, "total", j.total}
	if state != "running" {
		args = append(args, "bytes", j.bytes, "duration", time.Since(j.started).Round(time.Millisecond))
	}
	if failure != nil && state != "cancelled" {
		level = slog.LevelError
		args = append(args, "reason", logReason(failure))
	}
	j.s.Logger().Log(context.Background(), level, "Server job", args...)
}

func (s *Server) runTask(ctx context.Context, j *work) {
	q := &s.tasks
	defer signalIndex(q.wake)
	j.logState("running", nil)
	state, msg := "done", ""
	var failure any
	func() {
		defer func() {
			if e := recover(); e != nil {
				state = "failed"
				if ctx.Err() != nil {
					state = "cancelled"
					msg = ""
				} else {
					failure = e
					msg = asFault(e).Message
				}
			}
		}()
		check(ctx.Err())
		s.rootsMu.RLock()
		defer s.rootsMu.RUnlock()
		u := j.owner()
		u.home = s.openHome(u.ID)
		if u.home != nil {
			defer u.home.Root.Close()
		}
		ctx = context.WithValue(ctx, progressKey{}, j)
		j.target, j.undo = j.plan.Result.Target, j.plan.Result.Undo
		switch j.plan.Operation.Op {
		case "restore", "purge":
			j.runHistory(ctx, u)
		case "archive":
			j.prepareBundle(ctx, u)
		case "extract":
			j.target = s.unpack(ctx, u, j.plan.File, j.plan.Extract, j.owner)["path"].(string)
		default:
			j.mutations(ctx, u)
		}
		j.done = j.total
	}()
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.active, j.id)
	delete(q.running, j.id)
	if state == "cancelled" && q.ctx.Err() != nil {
		// Leave the last durable checkpoint for startup. An explicit
		// cancellation is recorded separately, even during shutdown.
		j.logState("interrupted", nil)
		return
	}
	if state == "done" {
		j.plan.Result.Steps = nil
	}
	j.plan.Result.Target, j.plan.Result.Undo, j.plan.Result.Skipped = j.target, j.undo, j.skipped
	j.plan.Result.Reused = j.stats.Reused
	result := jsonText(j.plan.Result)
	if _, e := s.db.Exec(`UPDATE background_jobs SET state=?,error=?,done=max(done,?),bytes=?,updated=?,spec=json_set(spec,'$.Result',json(?)) WHERE id=? AND state='running'`, state, msg, j.done, j.bytes, now(), result, j.id); e != nil {
		s.Logger().Error("Could not save job status", "job", logID(j.id), "reason", logReason(e))
		return
	}
	j.logState(state, failure)
}
func (j *work) owner() user {
	var u user
	e := j.s.db.QueryRow("SELECT id,name,admin,subject IS NOT NULL FROM users WHERE id=? AND disabled=0 AND (?=0 OR subject IS NOT NULL)", j.uid, j.s.settings.Load().OIDC.Only).Scan(&u.ID, &u.Name, &u.Admin, &u.OIDC)
	require(!errors.Is(e, sql.ErrNoRows), 403, "Account no longer active")
	check(e)
	return u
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
	if j.home == nil && j.stats.Phase != "snapshot" && j.stats.Phase != "finalizing" {
		j.stats.Processed += int64(n)
	}
	if j.stats.Phase == "verifying" {
		j.stats.Verified += int64(n)
	} else if j.home != nil && j.home.Phase == "verifying" {
		j.home.Verified += int64(n)
	} else if j.stats.Phase != "snapshot" && j.stats.Phase != "finalizing" && j.stats.Phase != "archiving" {
		j.bytes += int64(n)
	}
	if time.Since(j.last) > 500*time.Millisecond {
		j.progress()
	}
}
func (j *work) progress() {
	j.last = time.Now()
	if j.home != nil {
		j.saveHomeProgress(j.s.db)
		return
	}
	j.report()
	run(j.s.db, "UPDATE background_jobs SET done=?,bytes=?,updated=? WHERE id=?", j.done, j.bytes, now(), j.id)
}
