package server

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
)

// Only small, fixed-size IDs travel back from the review. In particular, never
// rerun a deletion filter after the user confirms it.
const maxHistoryItems = 100000

type historySelection struct {
	Volume, Op, Kind, Path, Q string
	All                       bool
	IDs                       []string
}

type historyTargets struct {
	Restore  []string `json:"restore"`
	Purge    []string `json:"purge"`
	Versions int      `json:"versions"`
	Sample   []object `json:"sample"`
	small    bool
}

func (s *Server) historyJobRoutes() {
	s.storageRoute("POST /api/v1/history/selection", s.prepareHistory)
	s.storageRoute("POST /api/v1/history/jobs", s.prepareHistory)
	s.route("GET /api/v1/jobs/{id}/history", func(w http.ResponseWriter, r *http.Request, u user) {
		id := r.PathValue("id")
		require(s.exists("SELECT 1 FROM background_jobs WHERE id=? AND uid=? AND kind IN ('restore','purge')", id, u.ID), 404, "Not found")
		respond(w, s.rows("SELECT id,error FROM history_job_items WHERE job=? ORDER BY position", id))
	})
}

func (s *Server) prepareHistory(w http.ResponseWriter, r *http.Request, u user) {
	require(u.device == nil, 403, "Sign in to run server jobs")
	var in historySelection
	decodeJSON(r, &in, 8<<20, "Invalid history selection")
	review := r.Pattern == "POST /api/v1/history/selection"
	if review {
		require(in.Op == "", 400, "Unexpected history operation")
	} else {
		require(in.Op == "restore" || in.Op == "purge" && !in.All, 400, "Provide the reviewed IDs for permanent deletion")
	}
	v := s.access(u, in.Volume, List|Read)
	targets := s.historyTargets(r.Context(), u, v, in)
	if review {
		respond(w, targets)
		return
	}
	ids := targets.Restore
	if in.Op == "purge" {
		ids = targets.Purge
	}
	require(len(ids) > 0, 409, "No eligible items. Refresh history and try again.")
	plan := taskPlan{Small: len(ids) <= 32 && targets.small}
	plan.Operation = operation{Volume: v.ID, Op: in.Op}
	id := s.enqueueWithItems(u.ID, plan, v.Name, len(ids), "", ids)
	respond(w, object{"id": id, "total": len(ids)})
}

func (s *Server) historyTargets(ctx context.Context, u user, v volume, in historySelection) historyTargets {
	out := historyTargets{Restore: []string{}, Purge: []string{}, Sample: []object{}, small: true}
	// The same ownership and folder filters as GET /history, in one read
	// snapshot. Explicit IDs keep their place even if a copy has expired.
	const fields = "h.actor,h.path,h.kind,h.dir,h.size,h.created"
	var query string
	var args []any
	if in.All {
		require(in.IDs == nil, 400, "Invalid history filter")
		query = "SELECT h.id," + fields + " FROM retained h WHERE " + historyFilter
		args = historyArgs(u, v, in.Path, in.Kind, in.Q)
	} else {
		require(in.Kind == "" && in.Path == "" && in.Q == "" && len(in.IDs) > 0 && len(in.IDs) <= maxHistoryItems, 400, "Invalid history selection")
		seen := make(map[string]bool, len(in.IDs))
		for _, id := range in.IDs {
			require(validHex(id, 24) && !seen[id], 400, "Duplicate or invalid history ID")
			seen[id] = true
		}
		query = "SELECT i.value," + fields + ` FROM json_each(?) i LEFT JOIN retained h ON h.id=i.value AND h.vid=? AND h.state='stored' AND h.expires>?`
		args = []any{jsonText(in.IDs), v.ID, now()}
	}
	if in.Op == "restore" {
		// Preserve the newest-first order within each depth, including
		// when a parent and a child were on different browser pages.
		query += " ORDER BY length(h.path)-length(replace(h.path,'/','')),h.rowid DESC"
	} else {
		query += " ORDER BY h.rowid DESC"
	}
	count := 0
	var id string
	var actor, p, kind sql.NullString
	var dir sql.NullBool
	var size, created sql.NullInt64
	for row := range s.queryContext(ctx, query, args...) {
		check(row.Scan(&id, &actor, &p, &kind, &dir, &size, &created))
		if !p.Valid {
			if in.Op == "restore" {
				out.Restore = append(out.Restore, id)
			}
			if in.Op == "purge" {
				out.Purge = append(out.Purge, id)
			}
			continue
		}
		rights := historyRights(v, u, actor.String, p.String)
		if rights == 0 {
			require(in.All || in.Op == "", 403, "History unavailable")
			continue
		}
		restore, purge := rights&Write != 0, rights&Delete != 0
		if !in.All && in.Op != "" {
			require(in.Op == "restore" && restore || in.Op == "purge" && purge, 403, "History unavailable")
		}
		if !restore && !purge {
			continue
		}
		count++
		require(count <= maxHistoryItems, 400, "More than 100,000 items. Narrow the history search.")
		out.small = out.small && !dir.Bool
		if restore && in.Op != "purge" {
			out.Restore = append(out.Restore, id)
		}
		if purge && in.Op != "restore" {
			out.Purge = append(out.Purge, id)
			if kind.String == "version" {
				out.Versions++
			}
			if in.Op == "" && len(out.Sample) < 4 {
				out.Sample = append(out.Sample, object{"id": id, "path": p.String, "size": size.Int64, "kind": kind.String, "created": created.Int64})
			}
		}
	}
	return out
}

// The scheduler claims the vault names (including purge vs restore of the
// same copy) and the live destinations for restores. Keep job specs small
// so polling Transfers never reads thousands of names or IDs.
func (j *work) claimHistory(paths *taskPaths) {
	op := j.plan.Operation
	var id, p, dest string
	for row := range j.s.query(`SELECT i.id,coalesce(h.path,''),coalesce(h.dest,'') FROM history_job_items i
 LEFT JOIN retained h ON h.id=i.id AND h.vid=? WHERE i.job=?`, op.Volume, j.id) {
		check(row.Scan(&id, &p, &dest))
		paths.add(op.Volume, vault(id))
		if op.Op == "restore" && p != "" {
			paths.add(op.Volume, p)
			if dest != "" && dest != p {
				paths.add(op.Volume, dest)
			}
		}
	}
}

func (j *work) runHistory(ctx context.Context, initial user) {
	op := j.plan.Operation
	j.phase(map[string]string{"restore": "restoring", "purge": "purging"}[op.Op])
	s := j.s
	// Never hold a row iterator across filesystem work. Successful copies
	// disappear atomically. A restart skips failures already reported by
	// this attempt. Only an explicit Retry clears those errors.
	var ids []string
	var id string
	for pos := -1; j.done < j.total; {
		check(ctx.Err())
		ids = ids[:0]
		for row := range s.query("SELECT position,id FROM history_job_items WHERE job=? AND position>? AND error='' ORDER BY position LIMIT 100", j.id, pos) {
			check(row.Scan(&pos, &id))
			ids = append(ids, id)
		}
		if len(ids) == 0 {
			break
		}
		for _, id := range ids {
			check(ctx.Err())
			reason := j.historyItem(ctx, initial, id)
			if reason == "" {
				j.done++
			} else {
				check(ctx.Err())
				run(s.db, "UPDATE history_job_items SET error=? WHERE job=? AND id=?", reason, j.id, id)
			}
			j.report()
		}
	}
	if j.done != j.total {
		var first string
		check(s.db.QueryRow("SELECT error FROM history_job_items WHERE job=? ORDER BY position LIMIT 1", j.id).Scan(&first))
		fail(409, strings.TrimSuffix(first, ".")+". Review the remaining items in Trash and versions.")
	}
}

func (j *work) historyItem(ctx context.Context, initial user, id string) (reason string) {
	s := j.s
	s.mu.Lock()
	defer s.mu.Unlock()
	check(ctx.Err())
	u := j.owner()
	u.home = initial.home
	defer func() {
		if e := recover(); e != nil {
			f := asFault(e)
			if f.Code >= 500 {
				panic(e)
			}
			reason = f.Message
		}
	}()
	s.applyHistory(ctx, u, id, j.plan.Operation.Op, j.plan.Operation.Volume)
	return ""
}
