package server

import (
	"context"
	"database/sql"
	"io/fs"
	"os"
	"slices"
)

// Only the worker that owns these paths may release the mutation lock.
// Reacquire even on cancellation or an I/O panic. Nothing may be published
// using the permission snapshot from before the unlocked interval.
func fileWork(ctx context.Context) *work {
	j, _ := ctx.Value(progressKey{}).(*work)
	if j != nil && j.recheck != nil {
		return j
	}
	return nil
}
func (j *work) unlocked(fn func()) {
	j.s.mu.Unlock()
	defer j.s.mu.Lock()
	fn()
}

func (j *work) stage(ctx context.Context, fn func()) {
	j.unlocked(fn)
	check(ctx.Err())
	j.recheck()
}

// With hidden-file restrictions this check walks every descendant. A
// worker can perform that scan under its path claims and revalidate after it.
func (v volume) checkSourceTree(ctx context.Context, p string) {
	checkSource := func() { v.checkTree(ctx, p, v.required, true) }
	if j := fileWork(ctx); j != nil && v.hide {
		j.stage(ctx, checkSource)
	} else {
		checkSource()
	}
}

// Byte counts describe this attempt. A verified move reads the original
// and the staged copy after copying, so both passes count towards progress.
func (j *work) measure(ctx context.Context, v volume, paths []string, move bool) {
	v.required |= List
	for i, p := range paths {
		check(ctx.Err())
		if j.plan.Choices[i+j.done] == "skip" {
			continue
		}
		// A missing later selection must still fail at its original batch index.
		func() {
			defer func() {
				switch failure := recover(); failure.(type) {
				case nil, fault, *fs.PathError:
				default:
					panic(failure)
				}
			}()
			j.stats.Size += v.size(ctx, p)
		}()
	}
	j.stats.Work = j.stats.Size
	if move {
		j.stats.Work *= 3
	}
}

func (j *work) mutations(ctx context.Context, initial user) {
	s := j.s
	op := j.plan.Operation
	rights, cross := operationRights(op)
	defer s.refreshIndex(op.Volume)
	if cross {
		defer s.refreshIndex(op.ToVolume)
	}
	restoring := len(j.plan.Restore) > 0
	if restoring {
		rights |= List
	}
	if (op.Op == "copy" || cross) && len(op.Paths) > 1 {
		j.measure(ctx, s.access(initial, op.Volume, rights), op.Paths[j.done:], op.Op == "move")
	}
	undoable := !restoring && len(j.plan.Replacements) == 0
	for i, choice := range j.plan.Choices {
		if i < j.done && choice == "skip" {
			j.skipped++
		}
	}
	if op.NewFolder && j.done == 0 && j.plan.Result.Group == "" {
		var group fs.FileInfo
		var root *os.Root
		func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			u := j.owner()
			u.home = initial.home
			v := s.access(u, op.Volume, rights)
			review := s.mutationPlan(ctx, u, v, v, op)
			review.resolve(op)
			j.beginPublish(ctx)
			s.createDestination(ctx, v, op, u.ID)
			root = v.Root
			group = v.inspect(op.To, false)
			j.plan.Result.Group = linkIdentity(group)
			s.tx(func(t *sql.Tx) {
				run(t, "UPDATE background_jobs SET spec=json_set(spec,'$.Result.group',?) WHERE id=?", j.plan.Result.Group, j.id)
				run(t, "UPDATE job_recovery SET publishing=0 WHERE job=?", j.id)
			})
			j.publishing = false
		}()
		defer func() {
			if j.done == 0 && s.tasks.ctx.Err() == nil {
				s.mu.Lock()
				defer s.mu.Unlock()
				// Only remove our own still-empty group.
				if st, err := root.Lstat(op.To); err == nil && os.SameFile(group, st) {
					if root.Remove(op.To) == nil {
						j.plan.Result.Group = ""
					}
				}
			}
		}()
	}
	for j.done < len(op.Paths) {
		check(ctx.Err())
		var step reversal
		if j.plan.Choices[j.done] == "skip" {
			j.skipped++
		} else {
			step = j.mutatePath(ctx, initial, rights, cross, j.done)
		}
		j.checkpoint(step, undoable)
	}
	if undoable {
		j.finishUndo(initial)
	}
}

func (j *work) mutatePath(ctx context.Context, initial user, rights int, cross bool, i int) reversal {
	s := j.s
	op := j.plan.Operation
	p := op.Paths[i]
	choice := j.plan.Choices[i]
	dst := j.plan.destination(i)
	one := op
	one.Paths = []string{p}
	if len(j.plan.Restore) > 0 {
		one.To = parent(dst)
		one.restore = dst
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	check(ctx.Err())
	access := func() (user, volume, volume) {
		u := j.owner()
		u.home = initial.home
		v := s.access(u, op.Volume, rights)
		to := v
		if cross {
			need := Write
			if len(j.plan.Restore) > 0 {
				need |= List
			}
			to = s.access(u, op.ToVolume, need)
		}
		if op.Op == "delete" || cross && op.Op == "move" {
			require(!j.plan.RetainedSource || v.Retention > 0, 409, "Trash was disabled. Review the deletion again.")
		}
		if choice == "replace" {
			require(!j.plan.RetainedTarget || to.Retention > 0, 409, "Version retention was disabled. Review the replacement again.")
		}
		require(stamp(v.inspect(p, false)) == j.plan.Identities[i], 409, "Source changed. Review the selection again.")
		if op.NewFolder {
			require(linkIdentity(to.inspect(op.To, false)) == j.plan.Result.Group, 409, "Destination folder changed. Review the selection again.")
		}
		return u, v, to
	}
	u, v, to := access()
	review := s.mutationPlan(ctx, u, v, to, one)
	j.plan.checkWarnings(review)
	var replace string
	switch choice {
	case "keep":
		dst = nextFreeName(to, dst)
	case "replace":
		replace = j.plan.Replacements[i]
		require(len(review.Conflicts) == 1 && review.Conflicts[0].Replace && review.Conflicts[0].identity == replace, 409, "Destination changed. Review the conflict again.")
	default:
		require(len(review.Conflicts) == 0, 409, "Destination exists. Resolve the name conflict first.")
	}
	if op.Op != "delete" {
		s.guardPaths(ctx, to, dst)
	}
	// Recheck the effective rules too. A membership change can affect a
	// descendant without a drive rules revision or top-level grant change.
	j.recheck = func() {
		actor, from, target := access()
		same := func(a, b volume) bool {
			return a.Rights == b.Rights && a.hide == b.hide && a.RulesRevision == b.RulesRevision && slices.Equal(a.restricted, b.restricted)
		}
		require(same(v, from) && same(to, target), 403, "Permission denied")
		current := s.mutationPlan(ctx, actor, from, target, one)
		if j.published != "" {
			// A retained move may still be snapshotting linked source files.
			// Our own publication necessarily changed the conflict proof.
			require(stamp(target.inspect(dst, false)) == j.published, 409, "Copy changed. Original kept.")
			j.plan.checkWarnings(current)
			return
		}
		require(current.Proof == review.Proof, 409, "Files or sharing changed. Review the operation again.")
		if op.Op != "delete" {
			require(target.unrestricted().inspect(parent(dst), false).IsDir(), 409, "Destination changed")
			if choice != "replace" {
				require(target.inspect(dst, true) == nil, 409, "Destination exists")
			}
		}
		v, to = from, target
	}
	defer func() { j.recheck = nil; j.published = "" }()
	trash := s.applySelection(ctx, u, v, to, op.Op, p, dst, replace)
	if len(op.Paths) == 1 && op.Op != "delete" {
		j.target = dst
	}
	return selectionUndo(v, to, p, dst, op.Op == "move", trash)
}

func (p *taskPlan) checkWarnings(review mutationPlan) {
	for _, warning := range review.Warnings {
		require(slices.Contains(p.Warnings, warning), 409, "Sharing changed. Review the selection again.")
	}
}
