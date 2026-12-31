package server

import (
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"maps"
	"path"
	"time"
)

// Two slots can run arbitrary work. Keep one additional slot available
// for short operations even when both bulk slots are busy.
const (
	taskSlots     = 3
	bulkSlots     = 2
	smallJobBytes = 16 << 20
)

type taskPaths struct {
	exact, ancestors map[string]bool
}

func (a *taskPaths) add(vid, name string) {
	p := vid + "/" + foldPath(name)
	if a.exact == nil {
		a.exact = map[string]bool{}
		a.ancestors = map[string]bool{}
	}
	a.exact[p] = true
	markAncestors(a.ancestors, parent(p))
}

func (a *taskPaths) merge(b taskPaths) {
	if a.exact == nil {
		*a = b
		return
	}
	maps.Copy(a.exact, b.exact)
	maps.Copy(a.ancestors, b.ancestors)
}

func (a taskPaths) overlaps(b taskPaths) bool {
	if len(a.exact)+len(a.ancestors) > len(b.exact)+len(b.ancestors) {
		return b.overlaps(a)
	}
	// Shared ancestors alone do not conflict. One side must claim the path.
	for p := range a.exact {
		if b.exact[p] || b.ancestors[p] {
			return true
		}
	}
	for p := range a.ancestors {
		if b.exact[p] {
			return true
		}
	}
	return false
}

func (p taskPlan) paths() taskPaths {
	op := p.Operation
	hasDestination := op.Op == "copy" || op.Op == "move"
	count := len(op.Paths)
	if hasDestination {
		count *= 2
	}
	a := taskPaths{make(map[string]bool, count), make(map[string]bool)}
	to := op.ToVolume
	if to == "" {
		to = op.Volume
	}
	for i, name := range op.Paths {
		if p.Choices[i] == "skip" {
			continue
		}
		a.add(op.Volume, name)
		if hasDestination {
			a.add(to, p.destination(i))
		}
	}
	if op.NewFolder {
		a.add(to, op.To)
	}
	if p.Extract != nil && p.ArchivePath != "" {
		a.add(op.Volume, p.ArchivePath)
		a.add(op.Volume, path.Join(parent(p.ArchivePath), p.Extract.Name))
	}
	return a
}

func (p taskPlan) destination(i int) string {
	if len(p.Restore) > 0 {
		return p.Restore[i]
	}
	return destinationFor(p.Operation, p.Operation.Paths[i])
}

// Never walk a directory on the request path just to assign a slot.
// A single empty folder deletion is cheap even on a retained drive.
func smallSource(v volume, p string, st fs.FileInfo, op operation) bool {
	if !st.IsDir() {
		return true
	}
	if op.Op != "delete" || len(op.Paths) != 1 || !v.permits(p, List) {
		return false
	}
	f, e := v.Root.Open(p)
	if e != nil {
		return false
	}
	defer f.Close()
	_, e = f.Readdirnames(1)
	return e == io.EOF
}

type taskSlot struct {
	paths    taskPaths
	small    bool
	progress taskProgress
}

// Caller holds q.mu. An upload must also avoid adding a hard link to
// a source after a worker has checked which files need Trash snapshots.
func (q *taskQueue) inUse(paths taskPaths, except string) bool {
	for id, slot := range q.running {
		if id != except && paths.overlaps(slot.paths) {
			return true
		}
	}
	return false
}

func (q *taskQueue) available(paths taskPaths, small bool, blocked taskPaths) string {
	// Keep overlapping requests in submission order even if the earlier
	// job has to wait for a bulk slot.
	if q.inUse(paths, "") || paths.overlaps(blocked) {
		return "path"
	}
	bulk := 0
	for _, slot := range q.running {
		if !slot.small {
			bulk++
		}
	}
	if len(q.running) >= taskSlots || !small && bulk >= bulkSlots {
		return "capacity"
	}
	return ""
}

// The dispatcher is the sole claimant. No goroutine is started just to
// wait for a conflicting job or for a free slot.
func (s *Server) dispatchTasks(ctx context.Context) {
	q := &s.tasks
	q.mu.Lock()
	defer q.mu.Unlock()
	clear(q.waiting)
	// Progress and recovery both change updated. Preserve submission order
	// across restarts, assigning a new position only on an explicit Retry.
	rows := checked(s.db.Query(`SELECT j.id,j.uid,j.spec,j.done,j.total FROM background_jobs j
 JOIN job_recovery r ON r.job=j.id WHERE j.state='queued' ORDER BY r.sequence`))
	defer rows.Close()
	var blocked taskPaths
	for rows.Next() && ctx.Err() == nil {
		j := &work{s: s, started: time.Now()}
		var raw string
		check(rows.Scan(&j.id, &j.uid, &raw, &j.done, &j.total))
		check(json.Unmarshal([]byte(raw), &j.plan))
		slot := &taskSlot{paths: j.plan.paths(), small: j.plan.Small, progress: taskProgress{Phase: "preparing", Done: j.done}}
		if op := j.plan.Operation; op.Op == "restore" || op.Op == "purge" {
			j.claimHistory(&slot.paths)
		}
		if reason := q.available(slot.paths, slot.small, blocked); reason != "" {
			q.waiting[j.id] = reason
			blocked.merge(slot.paths)
			continue
		}
		result := run(s.db, "UPDATE background_jobs SET state='running',updated=? WHERE id=? AND state='queued'", now(), j.id)
		if rowsAffected(result) == 0 {
			continue
		}
		child, cancel := context.WithCancel(ctx)
		q.active[j.id] = cancel
		q.running[j.id] = slot
		s.wg.Go(func() {
			defer cancel()
			s.runTask(child, j)
		})
	}
	check(rows.Err())
}

// Synchronous writers (including uploads and mounted clients) can't
// rename, remove or replace an active source, destination or ancestor.
// Called under Server.mu. Scheduler code never acquires Server.mu.
func (s *Server) guardPaths(ctx context.Context, v volume, names ...string) {
	q := &s.tasks
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.running) == 0 {
		return
	}
	j, _ := ctx.Value(progressKey{}).(*work)
	var paths taskPaths
	for _, name := range names {
		if name != "" {
			paths.add(v.ID, path.Join(v.prefix, name))
		}
	}
	owner := historyJobID(j)
	require(!q.inUse(paths, owner), 409, "A transfer is using this path. Wait for it to finish.")
	// A Keep both decision can allocate a name different from the plan.
	if slot := q.running[owner]; slot != nil {
		slot.paths.merge(paths)
	}
}
