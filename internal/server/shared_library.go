package server

import (
	"database/sql"
	"errors"
	"net/http"
	"os"
	"path"
	"strings"
	"time"
)

// A bookmark belongs to the viewer even when Review uses the sender's marks.
// Keep the grant and file ID together: a file may be available under several
// different grants, and its ID alone must never confer drive access.
func (b shareBrowser) sourceIDs() (direct, link string) {
	if b.link.direct != 0 {
		return b.link.id, ""
	}
	return "", b.link.id
}

func (s *Server) shareStars(b shareBrowser, viewer string, files, page []item, rel string) bool {
	direct, link := b.sourceIDs()
	marked := map[string]bool{}
	for _, row := range s.rows(`SELECT f.path FROM shared_library a JOIN files f ON f.id=a.fid
        WHERE a.kind='favourites' AND a.uid=? AND (a.direct=? OR a.link=?) AND f.vid=?`, viewer, direct, link, b.drive.ID) {
		marked[row["path"].(string)] = true
	}
	for i := range files {
		page[i].Favourite = marked[files[i].Path]
	}
	return b.members == nil && marked[path.Join(b.root, rel)]
}

func (s *Server) saveSharedItems(kind string) endpoint {
	return func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			Paths    []string
			Remove   bool
			ID, Name string
		}
		decode(r, &in)
		require(!in.Remove || kind == "favourites", 400, "Remove the item from its list")
		require(kind == "collection" || in.ID == "" && in.Name == "", 400, "Unexpected collection")
		if kind == "recent" {
			require(len(in.Paths) > 0 && len(in.Paths) <= 100, 400, "Choose 1 to 100 recent items")
		} else {
			require(len(in.Paths) > 0 && len(in.Paths) <= 500, 400, "Choose up to 500 items")
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.withShareBrowser(w, r, u, func(b shareBrowser) {
			direct, link := b.sourceIDs()
			items := make([]item, len(in.Paths))
			for i, rel := range in.Paths {
				p, st := b.resolve(rel)
				it := liveItem(p, st)
				if b.members != nil {
					it.Name = rel
				}
				items[i] = it
			}
			if kind == "collection" {
				if in.ID == "" {
					in.Name = s.collectionName(u.ID, "", in.Name)
				} else {
					require(in.Name == "", 400, "Choose a collection or enter a new name")
					require(s.exists("SELECT 1 FROM collections WHERE uid=? AND id=? AND search IS NULL", u.ID, in.ID), 404, "Collection unavailable")
				}
			}
			s.tx(func(t *sql.Tx) {
				if kind == "collection" && in.ID == "" {
					in.ID = newCollection(t, u.ID, in.Name, nil, nil, nil)
				}
				at := now()
				if kind == "recent" {
					at = time.Now().UnixNano() - int64(len(items))
				}
				for _, it := range items {
					if in.Remove {
						run(t, `DELETE FROM shared_library WHERE kind='favourites' AND uid=? AND (direct=? OR link=?)
							AND fid=(SELECT id FROM files WHERE vid=? AND path=?)`, u.ID, direct, link, b.drive.ID, it.Path)
						continue
					}
					if kind == "recent" {
						at++
					}
					fid := fileID(t, b.drive.ID, it.Path)
					// Revisiting updates the order without invalidating saved public URLs.
					run(t, `INSERT INTO shared_library(id,uid,kind,collection,fid,direct,link,label,folder,created)
						VALUES(?,?,?,nullif(?,''),?,nullif(?,''),nullif(?,''),?,?,?)
						ON CONFLICT DO UPDATE SET created=excluded.created,label=excluded.label,folder=excluded.folder
						WHERE excluded.kind='recent'`, token(), u.ID, kind, in.ID, fid, direct, link, it.Name, it.Dir, at)
				}
				switch kind {
				case "favourites":
					checkFavouriteLimit(t, u.ID)
				case "collection":
					checkCollectionLimit(t, in.ID)
				case "recent":
					trimRecent(t, u.ID)
				}
			})
			switch kind {
			case "favourites":
				id, saved := strings.CutPrefix(r.PathValue("token"), "saved-")
				closed := saved && in.Remove && !s.exists("SELECT 1 FROM shared_library WHERE id=? AND uid=?", id, u.ID)
				respond(w, object{"closed": closed})
			case "collection":
				respond(w, object{"id": in.ID})
			case "recent":
				respond(w, true)
			}
		})
	}
}

// Resolve moves by file ID, then check the current share boundary before
// deriving any display path. A selection always uses its original aliases.
func (b shareBrowser) savedItem(row object) item {
	require(row["vid"] == b.drive.ID, 404, "Saved item unavailable")
	p := row["path"].(string)
	if b.members != nil {
		for _, f := range b.members {
			if f.id == row["fid"] {
				return f.item(b.drive)
			}
		}
		fail(404, "Saved item unavailable")
	}
	require(withinPath(b.root, p), 404, "Saved item unavailable")
	rel := b.relative(p)
	_, st := b.resolve(rel)
	it := liveItem(p, st)
	it.Path = rel
	return it
}

const sharedLibraryQuery = `SELECT a.id,a.direct,a.link,a.fid,a.created,a.label,a.folder,f.vid,f.path
    FROM shared_library a JOIN files f ON f.id=a.fid WHERE a.uid=?`

func (s *Server) locateSharedItem(w http.ResponseWriter, b shareBrowser, uid, id string) {
	direct, link := b.sourceIDs()
	rows := s.rows(sharedLibraryQuery+" AND a.id=? AND (a.direct=? OR a.link=?)", uid, strings.TrimPrefix(id, "shared:"), direct, link)
	require(len(rows) == 1, 404, "Saved item unavailable")
	it := b.savedItem(rows[0])
	respond(w, object{"path": it.Path, "folder": it.Dir})
}

// One disconnected drive or revoked grant must not hide other saved items.
func ifSharedItemAvailable(fn func()) {
	defer func() {
		if e := recover(); e != nil {
			switch v := e.(type) {
			case fault:
				if v.Code == 400 || v.Code == 403 || v.Code == 404 || v.Code == 409 {
					return
				}
			case *os.PathError:
				return
			case error:
				if errors.Is(v, sql.ErrNoRows) {
					return
				}
			}
			panic(e)
		}
	}()
	fn()
}

func (s *Server) sharedLibraryItems(r *http.Request, u user, kind, collection string, dates map[string]int64) []object {
	rows := s.rows(sharedLibraryQuery+" AND a.kind=? AND a.collection IS nullif(?,'') ORDER BY a.direct,a.link,a.id", u.ID, kind, collection)
	var result []object
	for len(rows) > 0 {
		check(r.Context().Err())
		group := rows[:1]
		for len(group) < len(rows) && rows[len(group)]["direct"] == group[0]["direct"] && rows[len(group)]["link"] == group[0]["link"] {
			group = rows[:len(group)+1]
		}
		rows = rows[len(group):]
		add := func(b shareBrowser) {
			for _, row := range group {
				ifSharedItemAvailable(func() {
					it := b.savedItem(row)
					id := row["id"].(string)
					source := "/direct-shares/" + b.link.id
					location := "Shared with me"
					if b.link.direct == 0 {
						source = "/public/saved-" + id
						location = "Public link"
					}
					locked := b.link.hash != ""
					if locked {
						// The unlock cookie is scoped to the link. Until it
						// is presented, show only the previously saved label.
						it = item{Name: row["label"].(string), Dir: row["folder"].(int64) != 0}
					} else if it.Path != "" && b.members == nil {
						location += "/" + path.Base(b.root)
					}
					it.ID = "shared:" + id
					it.Favourite = kind == "favourites"
					dates[it.ID] = row["created"].(int64)
					result = append(result, object{"item": it, "share": object{"apiPath": source, "location": location,
						"locked": locked, "download": !locked && b.link.permissions&guestGet != 0}})
				})
			}
		}
		open := func(g guestTarget) { add(shareBrowser{guestTarget: g}) }
		ifSharedItemAvailable(func() {
			if id, ok := group[0]["direct"].(string); ok {
				s.withDirect(id, u, directView, open)
			} else {
				link := s.savedPublicLink(group[0]["id"].(string), u.ID)
				s.withPublicTarget(link, guestRead, open, func(link publicShare) { add(s.sharedSelection(link)) })
			}
		})
	}
	return result
}
