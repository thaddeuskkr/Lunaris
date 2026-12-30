package server

import (
	"database/sql"
	"net/http"
)

func (s *Server) favouriteRoutes() {
	s.storageRoute("GET /api/v1/favourites", func(w http.ResponseWriter, r *http.Request, u user) {
		s.savedItems(w, r, u, s.rows("SELECT f.id,f.vid,f.path FROM favourites a JOIN files f ON a.fid=f.id WHERE a.uid=? ORDER BY a.created DESC,f.path", u.ID))
	})
	s.storageRoute("PUT /api/v1/favourites", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			IDs    []string
			Remove bool
		}
		decode(r, &in)
		require(len(in.IDs) > 0 && len(in.IDs) <= 500, 400, "Choose up to 500 items")
		s.mu.Lock()
		defer s.mu.Unlock()
		if !in.Remove {
			s.checkLibraryItems(u, in.IDs)
		}
		s.tx(func(t *sql.Tx) {
			for _, id := range in.IDs {
				if in.Remove {
					run(t, "DELETE FROM favourites WHERE uid=? AND fid=?", u.ID, id)
				} else {
					run(t, "INSERT OR IGNORE INTO favourites VALUES(?,?,?)", u.ID, id, now())
				}
			}
			var n int
			check(t.QueryRow("SELECT count(*) FROM favourites WHERE uid=?", u.ID).Scan(&n))
			require(n <= 500, 409, "Remove a favourite before adding another")
		})
		respond(w, true)
	})
}

func (s *Server) savedItems(w http.ResponseWriter, r *http.Request, u user, rows []object) {
	vs := map[string]volume{}
	for _, v := range s.volumes(u) {
		vs[v.ID] = v
	}
	out := []object{}
	grouped := map[string][]item{}
	for _, row := range rows {
		v, ok := vs[row["vid"].(string)]
		p := row["path"].(string)
		if !ok || !v.permits(p, List) {
			continue
		}
		st, e := visibleEntry(v.Root, p)
		if e != nil || st == nil {
			continue
		}
		it := liveItem(p, st)
		it.ID, it.Rights = row["id"].(string), v.rightsAt(p)
		grouped[v.ID] = append(grouped[v.ID], it)
		out = append(out, object{"volume": v.ID, "item": len(grouped[v.ID]) - 1})
	}
	for vid, items := range grouped {
		s.sizes.annotate(u.ID, vs[vid], items)
		s.loadMarkings(r.Context(), vs[vid], u.ID, items, false)
		s.tx(func(t *sql.Tx) {
			for i := range items {
				photoIDs(t, vid, &items[i])
			}
		})
	}
	for _, row := range out {
		row["item"] = grouped[row["volume"].(string)][row["item"].(int)]
	}
	respond(w, out)
}
