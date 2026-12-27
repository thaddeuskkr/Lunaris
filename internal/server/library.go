package server

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// A collection is a personal list of file IDs. Smart folders store only
// search criteria and a scope, never a snapshot of results or access grants.
type savedSearch struct {
	Query   string            `json:"query"`
	Filters map[string]string `json:"filters,omitempty"`
}

func (search savedSearch) validate() {
	require(len(search.Query) <= 1024 && (strings.TrimSpace(search.Query) != "" || len(search.Filters) > 0), 400, "Choose search criteria")
	for field, value := range search.Filters {
		switch field {
		case "days":
			require((value == "1" || value == "7" || value == "30" || value == "90") && search.Filters["from"] == "" && search.Filters["until"] == "", 400, "Invalid modified time window")
		case "kind", "within", "exclude", "ext", "min", "max", "unit", "from", "until", "tag", "flag", "colour", "tags", "taken", "duplicates", "integrity":
			require(len(value) <= 1024, 400, "Shorten the filter")
		default:
			fail(400, "Unknown search filter")
		}
	}
}

// The caller holds the storage and file locks. Resolve the drive once per
// request, but check the current rules and filesystem for every saved path.
func (s *Server) checkLibraryItems(u user, ids []string) {
	if len(ids) == 0 {
		return
	}
	if len(ids) == 1 {
		s.linkedItem(u, ids[0], List)
		return
	}
	rows := s.rows("SELECT f.vid,f.path FROM json_each(?) a JOIN files f ON f.id=a.value ORDER BY a.key", jsonText(ids))
	require(len(rows) == len(ids), 404, "File unavailable")
	drives := map[string]volume{}
	for _, row := range rows {
		vid := row["vid"].(string)
		v, ok := drives[vid]
		if !ok {
			v = s.access(u, vid, List)
			drives[vid] = v
		}
		v.inspect(row["path"].(string), false)
	}
}

func rememberItems(t *sql.Tx, uid string, ids ...string) {
	// Give rapid opens a deterministic order and prune only once. Recovery
	// may finish a publication after its account was deleted.
	first := time.Now().UnixNano() - int64(len(ids)-1)
	run(t, `INSERT OR REPLACE INTO recently_used
		SELECT u.id,a.value,?+a.key FROM users u,json_each(?) a WHERE u.id=? ORDER BY a.key`, first, jsonText(ids), uid)
	run(t, "DELETE FROM recently_used WHERE rowid IN (SELECT rowid FROM recently_used WHERE uid=? ORDER BY touched DESC LIMIT -1 OFFSET 100)", uid)
}

func (s *Server) libraryRoutes() {
	s.storageRoute("GET /api/v1/recent", func(w http.ResponseWriter, r *http.Request, u user) {
		s.savedItems(w, r, u, s.rows("SELECT f.id,f.vid,f.path FROM recently_used a JOIN files f ON a.fid=f.id WHERE a.uid=? ORDER BY a.touched DESC", u.ID))
	})
	s.storageRoute("POST /api/v1/recent", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			ID  string
			IDs []string
		}
		decode(r, &in)
		if in.ID != "" {
			require(in.IDs == nil, 400, "Use either id or ids")
			in.IDs = []string{in.ID}
		}
		require(len(in.IDs) > 0 && len(in.IDs) <= 100, 400, "Choose 1 to 100 recent items")
		s.mu.RLock()
		defer s.mu.RUnlock()
		s.checkLibraryItems(u, in.IDs)
		s.tx(func(t *sql.Tx) { rememberItems(t, u.ID, in.IDs...) })
		respond(w, true)
	})
	s.route("DELETE /api/v1/recent", func(w http.ResponseWriter, r *http.Request, u user) {
		run(s.db, "DELETE FROM recently_used WHERE uid=?", u.ID)
		respond(w, true)
	})
	s.route("DELETE /api/v1/recent/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		run(s.db, "DELETE FROM recently_used WHERE uid=? AND fid=?", u.ID, r.PathValue("id"))
		respond(w, true)
	})
	s.storageRoute("GET /api/v1/collections", func(w http.ResponseWriter, r *http.Request, u user) {
		drives := map[string]volume{}
		for _, v := range s.volumes(u) {
			drives[v.ID] = v
		}
		entries := []object{}
		for _, row := range s.rows(`SELECT c.id,c.name,c.vid AS volume,c.search,coalesce(f.path,'') AS path
    FROM collections c LEFT JOIN files f ON c.folder=f.id WHERE c.uid=? ORDER BY c.name`, u.ID) {
			if spec, ok := row["search"].(string); ok {
				v, ok := drives[row["volume"].(string)]
				p := row["path"].(string)
				if !ok || !v.permits(p, List) {
					continue
				}
				if p != "" {
					st, e := visibleEntry(v.Root, p)
					if e != nil || st == nil || !st.IsDir() {
						continue
					}
				}
				row["search"] = json.RawMessage(spec)
			}
			entries = append(entries, row)
		}
		respond(w, entries)
	})
	s.storageRoute("POST /api/v1/collections", s.saveCollection)
	s.route("DELETE /api/v1/collections/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		n, _ := run(s.db, "DELETE FROM collections WHERE uid=? AND id=?", u.ID, r.PathValue("id")).RowsAffected()
		require(n == 1, 404, "Collection unavailable")
		respond(w, true)
	})
	s.storageRoute("GET /api/v1/collections/{id}/items", func(w http.ResponseWriter, r *http.Request, u user) {
		id := r.PathValue("id")
		require(s.exists("SELECT 1 FROM collections WHERE uid=? AND id=? AND search IS NULL", u.ID, id), 404, "Collection unavailable")
		s.savedItems(w, r, u, s.rows(`SELECT f.id,f.vid,f.path FROM collection_items a JOIN files f ON a.fid=f.id JOIN collections c ON c.id=a.collection
    WHERE c.uid=? AND a.collection=? ORDER BY a.created DESC,f.path`, u.ID, id))
	})
	s.storageRoute("PUT /api/v1/collections/{id}/items", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			IDs    []string
			Remove bool
		}
		decode(r, &in)
		s.mu.Lock()
		defer s.mu.Unlock()
		id := r.PathValue("id")
		require(s.exists("SELECT 1 FROM collections WHERE uid=? AND id=? AND search IS NULL", u.ID, id), 404, "Collection unavailable")
		require(len(in.IDs) > 0 && len(in.IDs) <= 500, 400, "Choose up to 500 items")
		if !in.Remove {
			s.checkLibraryItems(u, in.IDs)
		}
		s.tx(func(t *sql.Tx) { changeMembers(t, id, in.IDs, in.Remove) })
		respond(w, true)
	})
}

func changeMembers(t *sql.Tx, id string, ids []string, remove bool) {
	for _, fid := range ids {
		if remove {
			run(t, "DELETE FROM collection_items WHERE collection=? AND fid=?", id, fid)
		} else {
			run(t, "INSERT OR IGNORE INTO collection_items VALUES(?,?,?)", id, fid, now())
		}
	}
	var n int
	check(t.QueryRow("SELECT count(*) FROM collection_items WHERE collection=?", id).Scan(&n))
	require(n <= 500, 409, "Each collection holds up to 500 items")
}

func (s *Server) saveCollection(w http.ResponseWriter, r *http.Request, u user) {
	var in struct {
		ID, Name, Volume, Path string
		IDs                    []string
		Search                 *savedSearch
	}
	decode(r, &in)
	name := strings.TrimSpace(in.Name)
	require(name != "" && utf8.RuneCountInString(name) <= 80 && strings.IndexFunc(name, unicode.IsControl) < 0 && !strings.EqualFold(name, "Favourites") && !strings.EqualFold(name, "Recent"), 400, "Choose a unique name of up to 80 characters")
	s.mu.Lock()
	defer s.mu.Unlock()
	require(len(in.IDs) <= 500 && (len(in.IDs) == 0 || in.Search == nil && in.ID == ""), 400, "Choose up to 500 items for a new collection")
	require(!s.exists("SELECT 1 FROM collections WHERE uid=? AND name=? AND id<>?", u.ID, name, in.ID), 409, "This name is already in use")
	s.checkLibraryItems(u, in.IDs)
	var spec, vid, folder any
	if in.Search != nil {
		in.Search.validate()
		v := s.access(u, in.Volume, List)
		require(v.inspect(in.Path, false).IsDir(), 400, "Select a folder")
		spec, vid = jsonText(in.Search), v.ID
	}
	id := in.ID
	s.tx(func(t *sql.Tx) {
		if in.Search != nil && in.Path != "" {
			folder = fileID(t, in.Volume, in.Path)
		}
		if id != "" {
			var result sql.Result
			if in.Search == nil {
				result = run(t, "UPDATE collections SET name=? WHERE uid=? AND id=?", name, u.ID, id)
			} else {
				result = run(t, "UPDATE collections SET name=?,vid=?,folder=?,search=? WHERE uid=? AND id=? AND search IS NOT NULL", name, vid, folder, spec, u.ID, id)
			}
			n, _ := result.RowsAffected()
			require(n == 1, 404, "Collection unavailable")
			return
		}
		var n int
		check(t.QueryRow("SELECT count(*) FROM collections WHERE uid=?", u.ID).Scan(&n))
		require(n < 100, 409, "Remove a collection or smart folder before adding another")
		id = token()
		run(t, "INSERT INTO collections(id,uid,name,vid,folder,search) VALUES(?,?,?,?,?,?)", id, u.ID, name, vid, folder, spec)
		changeMembers(t, id, in.IDs, false)
	})
	respond(w, object{"id": id})
}
