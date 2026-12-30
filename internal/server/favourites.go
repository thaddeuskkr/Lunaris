package server

import (
	"cmp"
	"database/sql"
	"net/http"
	"slices"
	"strings"
)

func (s *Server) favouriteRoutes() {
	s.storageRoute("GET /api/v1/favourites", func(w http.ResponseWriter, r *http.Request, u user) {
		rows := s.rows("SELECT f.id,f.vid,f.path,a.created FROM favourites a JOIN files f ON a.fid=f.id WHERE a.uid=? ORDER BY a.created DESC,f.path", u.ID)
		s.savedItems(w, r, u, rows, "favourites", "")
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
					if bookmark, ok := strings.CutPrefix(id, "shared:"); ok && u.device == nil {
						run(t, "DELETE FROM shared_library WHERE kind='favourites' AND uid=? AND id=?", u.ID, bookmark)
					} else {
						run(t, "DELETE FROM favourites WHERE uid=? AND fid=?", u.ID, id)
					}
				} else {
					run(t, "INSERT OR IGNORE INTO favourites VALUES(?,?,?)", u.ID, id, now())
				}
			}
			checkFavouriteLimit(t, u.ID)
		})
		respond(w, true)
	})
}

// Both sources use the same clock within each list. Resolve each through
// its own permission checks before merging the visible results.
func (s *Server) savedItems(w http.ResponseWriter, r *http.Request, u user, rows []object, kind, collection string) {
	out := s.libraryItems(r, u, rows)
	dates := make(map[string]int64, len(rows))
	for _, row := range rows {
		dates[row["id"].(string)] = row["created"].(int64)
	}
	shared := s.sharedLibraryItems(r, u, kind, collection, dates)
	if len(shared) > 0 {
		out = append(out, shared...)
		slices.SortStableFunc(out, func(a, b object) int {
			x, y := a["item"].(item), b["item"].(item)
			return cmp.Or(cmp.Compare(dates[y.ID], dates[x.ID]), cmp.Compare(x.Path, y.Path))
		})
	}
	respond(w, out)
}

func checkFavouriteLimit(t *sql.Tx, uid string) {
	var n int
	check(t.QueryRow("SELECT (SELECT count(*) FROM favourites WHERE uid=?1)+(SELECT count(*) FROM shared_library WHERE kind='favourites' AND uid=?1)", uid).Scan(&n))
	require(n <= 500, 409, "Remove a favourite before adding another")
}

func (s *Server) libraryItems(r *http.Request, u user, rows []object) []object {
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
		s.annotateFolderSizes(u.ID, vs[vid], items)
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
	return out
}
