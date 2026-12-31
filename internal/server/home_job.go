package server

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"net/http"
	"syscall"
	"time"
)

const homeJobKind = "private-storage"

// Only progress goes in the persistent job spec. The reviewed account edits
// stay in memory and must never be replayed after a restart.
type homeProgress struct {
	Phase    string `json:"phase"`
	Size     int64  `json:"size"`
	Verified int64  `json:"verified"`
}

func (j *work) saveHomeProgress(db executor) {
	run(db, "UPDATE background_jobs SET spec=?,done=?,bytes=?,updated=? WHERE id=?", jsonText(j.home), j.done, j.bytes, now(), j.id)
}

func acceptedMove(w http.ResponseWriter, job, uid string) {
	out := object{"job": job}
	if uid != "" {
		out["id"] = uid
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	respond(w, out)
}

// Keep metadata-only saves synchronous. An actual move transfers ownership
// of the open roots and the reservation to a server worker before responding.
func (c *homeChange) apply(r *http.Request, actor string, edit func(*sql.Tx), after func()) string {
	handedOff := false
	defer func() {
		if !handedOff {
			c.close()
		}
	}()
	s := c.s
	save := func(t *sql.Tx) {
		if edit != nil {
			edit(t)
		}
		c.save(t)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	require(s.current(r).Admin, 403, "Administrator required")
	check(r.Context().Err())
	if len(c.moves) == 0 {
		s.tx(save)
		after()
		return ""
	}
	for i := range c.moves {
		c.moves[i].checkTransfers(s)
	}
	label := "Default location"
	if c.uid != "" {
		check(s.db.QueryRow("SELECT name FROM users WHERE id=?", c.uid).Scan(&label))
	}
	j := &work{s: s, id: token(), uid: actor, total: len(c.moves), home: &homeProgress{Phase: "scanning"}}
	q := &s.tasks
	q.mu.Lock()
	defer q.mu.Unlock()
	require(q.ctx.Err() == nil, 409, "Server is stopping")
	run(s.db, `INSERT INTO background_jobs(id,uid,kind,label,spec,state,created,updated,total)
 VALUES(?,?,?,?,?,'running',?,?,?)`, j.id, actor, homeJobKind, label, jsonText(j.home), now(), now(), j.total)
	ctx, cancel := context.WithCancel(q.ctx)
	q.active[j.id] = cancel
	handedOff = true
	s.wg.Go(func() {
		defer cancel()
		c.run(context.WithValue(ctx, progressKey{}, j), j, save, after)
	})
	return j.id
}

func (c *homeChange) run(ctx context.Context, j *work, save func(*sql.Tx), after func()) {
	s := c.s
	q := &s.tasks
	j.started = time.Now()
	j.logState("running", nil)
	defer func() {
		e := recover()
		state, msg := "done", ""
		if !c.committed {
			state = "failed"
			switch err := e.(type) {
			case fault:
				msg = err.Message
			case error:
				switch {
				case errors.Is(err, context.Canceled):
					state = "cancelled"
				case errors.Is(err, syscall.ENOSPC):
					msg = "Not enough space at the destination."
				case errors.Is(err, fs.ErrPermission):
					msg = "Check the server's access to both locations."
				default:
					msg = "Could not complete the move. Check both locations and account settings."
				}
			default:
				msg = "Could not complete the move."
			}
			if ctx.Err() != nil {
				state, msg = "cancelled", ""
			}
		}
		q.mu.Lock()
		defer q.mu.Unlock()
		delete(q.active, j.id)
		if _, err := s.db.Exec("UPDATE background_jobs SET state=?,error=?,done=?,bytes=?,updated=? WHERE id=?", state, msg, j.done, j.bytes, now(), j.id); err != nil {
			s.Logger().Error("Could not save private storage job status", "job", logID(j.id), "reason", logReason(err))
			return
		}
		j.logState(state, e)
	}()
	defer c.close()
	for i := range c.moves {
		j.home.Size += c.moves[i].measure(ctx, s)
	}
	j.home.Phase = "copying"
	j.progress()
	for i := range c.moves {
		check(ctx.Err())
		c.moves[i].stage(ctx, j, c.dest)
		j.done++
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// Serialize the last cancellation check with the Jobs action. From here
	// through cleanup a late cancel must not report a committed move as stopped.
	q.mu.Lock()
	delete(q.active, j.id)
	q.mu.Unlock()
	check(ctx.Err())
	require(j.owner().Admin, 403, "The administrator no longer has access.")
	j.home.Phase = "finalizing"
	j.progress()
	s.tx(func(t *sql.Tx) {
		save(t)
		j.home.Phase = "cleanup"
		j.saveHomeProgress(t)
	})
	c.commit()
	after()
}

// Count every logical file, including Trash and each name of a hard link.
// Copy and both verification reads use this same unit of work.
func (m *homeMove) measure(ctx context.Context, s *Server) int64 {
	check(ctx.Err())
	root := m.open(s)
	defer root.Close()
	var size int64
	check(fs.WalkDir(root.FS(), ".", func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		check(ctx.Err())
		if !entry.IsDir() {
			info, err := entry.Info()
			check(err)
			require(info.Mode().IsRegular(), 409, "Private storage contains a symlink or special file. The original is unchanged.")
			size += info.Size()
		}
		return nil
	}))
	return size
}
