package server

import (
	"context"
	"database/sql"
	"encoding/json"
)

// Only the scheduler starts workers, and it does so after this transaction.
// Unknown older file jobs have no way to distinguish staging from publication.
func (s *Server) recoverTasks() {
	s.tx(func(t *sql.Tx) {
		at := now()
		run(t, `UPDATE background_jobs SET state='cancelled',error='',updated=?
 WHERE state='running' AND id IN (SELECT job FROM job_recovery WHERE cancelled=1)`, at)
		// History has a durable outstanding set and a per-copy intent. The
		// last item can be committed just before the worker records "done".
		run(t, `UPDATE background_jobs SET state=CASE WHEN done=total THEN 'done' ELSE 'queued' END,
 error='',updated=? WHERE state='running' AND kind IN ('restore','purge')
 AND done+(SELECT count(*) FROM history_job_items WHERE job=background_jobs.id)=total`, at)
		run(t, `UPDATE background_jobs SET state='queued',error='',bytes=0,updated=?
 WHERE state='running' AND kind IN ('copy','move','delete','extract','archive')
 AND id IN (SELECT job FROM job_recovery WHERE publishing=0 AND cancelled=0)`, at)
		run(t, `UPDATE background_jobs SET state='failed',error='Server restarted. Check the destination before retrying.',updated=? WHERE state='running'`, at)
		run(t, `INSERT OR IGNORE INTO job_recovery(job) SELECT id FROM background_jobs
 WHERE state='queued' AND kind<>'private-storage' ORDER BY updated,rowid`)
	})
}

// Only hidden staging can be resumed. From the first visible change through
// the item checkpoint, a generic mutation cannot safely be repeated. This
// includes both halves of a cross-drive move, even with Keep both selected.
func (j *work) beginPublish(ctx context.Context) {
	if j == nil || j.publishing {
		return
	}
	check(ctx.Err())
	require(rowsAffected(run(j.s.db, "UPDATE job_recovery SET publishing=1 WHERE job=? AND cancelled=0", j.id)) == 1, 409, "Job no longer active")
	j.publishing = true
}

// Keep each reversal next to the corresponding completed item. Rewriting
// the entire plan and Undo prefix for every item would be quadratic.
func (j *work) checkpoint(step reversal, undoable bool) {
	j.s.tx(func(t *sql.Tx) {
		if undoable && (step.Source != "" || j.plan.Operation.Op == "move" && j.plan.Choices[j.done] != "skip") {
			run(t, "INSERT INTO job_reversals(job,position,step) VALUES(?,?,?)", j.id, j.done, jsonText(step))
		}
		if j.publishing {
			run(t, "UPDATE job_recovery SET publishing=0 WHERE job=?", j.id)
		}
		if j.target != "" {
			run(t, "UPDATE background_jobs SET spec=json_set(spec,'$.Result.target',?) WHERE id=?", j.target, j.id)
		}
		run(t, "UPDATE background_jobs SET done=?,bytes=?,updated=? WHERE id=?", j.done+1, j.bytes, now(), j.id)
	})
	j.publishing = false
	j.done++
	j.report()
}

func (j *work) finishUndo(u user) {
	if j.undo != "" {
		return
	}
	steps := j.plan.Result.Steps // prefix from a job created before durable checkpoints
	for _, raw := range j.s.textColumn("SELECT step FROM job_reversals WHERE job=? ORDER BY position", j.id) {
		var step reversal
		check(json.Unmarshal([]byte(raw), &step))
		steps = append(steps, step)
	}
	j.undo = j.s.storeJobUndo(u, steps, j.id)
}
