package server

import (
	"database/sql"
	"net/http"
	"strconv"
)

// Keep undo authority server-side. A browser can request a reversal but
// cannot nominate a different item, path or user.
type reversal struct {
	source, destination, before, after, identity, trash string
}

func movedItem(from, to volume, src, dst string) reversal {
	st, err := visibleEntry(to.Root, dst)
	if err != nil || st == nil || !to.permits(dst, List|Move|Write) || !from.permits(src, List|Write) {
		return reversal{}
	}
	if from.ID != to.ID && !to.permits(dst, Read|Delete) {
		return reversal{}
	}
	return reversal{source: from.ID, destination: to.ID, before: src, after: dst, identity: stamp(st)}
}
func (s *Server) saveUndo(w http.ResponseWriter, u user, steps []reversal) {
	if len(steps) == 0 {
		return
	}
	for _, step := range steps {
		if step.source == "" {
			return
		}
	}
	id := token()
	expires := now() + 300
	s.tx(func(t *sql.Tx) {
		for i, x := range steps {
			run(t, "INSERT INTO undo_steps(id,seq,uid,vid,destination,original,current,stamp,trash,expires) VALUES(?,?,?,?,?,?,?,?,?,?)", id, i, u.ID, x.source, x.destination, x.before, x.after, x.identity, x.trash, expires)
		}
	})
	w.Header().Set("X-Lunaris-Undo", id)
}

func (s *Server) undoOperation(w http.ResponseWriter, r *http.Request, u user) {
	id := r.PathValue("id")
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.current(r)
	require(current.ID == u.ID, 401, "Session expired")
	current.home = u.home
	steps := s.rows("SELECT seq,vid,destination,original,current,stamp,trash FROM undo_steps WHERE id=? AND uid=? AND expires>? ORDER BY seq DESC", id, u.ID, now())
	require(len(steps) > 0, 404, "Undo has expired or was already used")
	drives := map[string]volume{}
	for _, v := range s.volumes(current) {
		drives[v.ID] = v
	}
	type action struct {
		from, to                       volume
		before, after, identity, trash string
		dir                            bool
	}
	work := make([]action, 0, len(steps))
	// Check the entire batch before touching the first item. The individual
	// moves and restores still use exclusive publication in case of disk races.
	for _, row := range steps {
		check(r.Context().Err())
		a := action{from: drives[row["destination"].(string)], to: drives[row["vid"].(string)], before: row["original"].(string), after: row["current"].(string), identity: row["stamp"].(string), trash: row["trash"].(string)}
		require(a.to.ID != "" && a.from.ID != "", 403, "Drive access changed")
		a.to.required = List | Write
		if a.trash != "" {
			a.to.required |= Read
			check(s.db.QueryRow(`SELECT dir,stamp FROM retained WHERE id=? AND vid=? AND path=? AND actor=? AND state='stored' AND kind='trash' AND expires>?`, a.trash, a.to.ID, a.before, u.ID, now()).Scan(&a.dir, &a.identity))
		} else {
			a.from.required = List | Write | Move
			if a.from.ID != a.to.ID {
				a.from.required |= Read | Delete
			} else {
				a.to.required |= Move
			}
			st := a.from.inspect(a.after, false)
			require(stamp(st) == a.identity, 409, "The moved item has changed. Nothing was undone.")
			if st.IsDir() {
				a.from.checkTree(r.Context(), a.after, a.from.required, true)
				a.to.checkTree(r.Context(), a.before, a.to.required, false)
			}
			if a.from.ID == a.to.ID {
				a.from.checkMove(a.after, a.before)
			}
		}
		require(a.to.inspect(a.before, true) == nil, 409, "The original name is in use. Nothing was undone.")
		require(a.to.inspect(parent(a.before), false).IsDir(), 409, "The original folder is missing")
		work = append(work, a)
	}
	for i, a := range work {
		check(r.Context().Err())
		w.Header().Set("X-Lunaris-Failed-Index", strconv.Itoa(i))
		if a.trash != "" {
			restored := s.restoreHistory(r.Context(), a.to, a.trash, a.before, a.dir, a.identity)
			s.emitEvent(a.to, current.ID, "restore", a.before, restored)
		} else {
			require(stamp(a.from.inspect(a.after, false)) == a.identity, 409, "The moved item changed")
			if a.from.ID == a.to.ID {
				s.mutateOne(r.Context(), current, a.from, "move", a.after, a.before, false)
			} else {
				s.crossDrive(r.Context(), current, a.from, a.to, a.after, a.before, true)
			}
		}
		run(s.db, "DELETE FROM undo_steps WHERE id=? AND seq=?", id, steps[i]["seq"])
	}
	for vid := range drives {
		if vid == work[0].from.ID || vid == work[0].to.ID {
			s.refreshIndex(vid)
		}
	}
	w.Header().Del("X-Lunaris-Failed-Index")
	respond(w, object{"count": len(work)})
}
