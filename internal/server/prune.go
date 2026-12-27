package server

import (
	"net/http"
)

// A mirror client must never turn an out-of-date directory listing into a
// recursive deletion. Match both the durable ID and the object at that path.
// Directory versions ignore mtime so removing listed children does not make
// an empty directory impossible to remove. Remove still checks emptiness.
func (s *Server) pruneRoutes() {
	s.storageRoute("POST /api/v1/prune", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct{ Volume, ID, Path, Version string }
		decode(r, &in)
		valid(in.Path)
		require(in.Path != "" && in.ID != "" && in.Version != "", 400, "Select a versioned item")
		s.mu.Lock()
		defer s.mu.Unlock()
		current := s.current(r)
		require(current.ID == u.ID, 401, "Session expired")
		current.home = u.home
		v := s.access(current, in.Volume, List|Read|Delete)
		var id string
		check(s.db.QueryRow("SELECT id FROM files WHERE vid=? AND path=?", v.ID, in.Path).Scan(&id))
		st := v.inspect(in.Path, false)
		require(id == in.ID && digest(linkIdentity(st)) == in.Version, 409, "Item changed. Review the sync again.")
		check(r.Context().Err())
		s.deleteItem(r.Context(), v, in.Path, u.ID, st, true)
		defer s.refreshIndex(v.ID)
		respond(w, true)
	})
}
