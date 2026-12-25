package server

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"os"
	"slices"
	"strings"
)

const (
	List = 1 << iota
	Read
	Write
	Delete
	Share
	All = List | Read | Write | Delete | Share
)

type volume struct {
	ID, Name string
	Quota    int64
	Personal bool
	Rights   int
	Root     *os.Root `json:"-"`
}

func (s *Server) volumes(u user) []volume {
	out := []volume{}
	rows := s.rows(`SELECT v.id,v.name,v.root,v.location,v.quota,coalesce(g.rights,0) rights
 FROM volumes v LEFT JOIN grants g ON v.id=g.vid AND (g.principal=? OR g.principal IN (SELECT gid FROM members WHERE uid=?))
 WHERE v.enabled=1 AND v.id NOT IN (SELECT vid FROM homes) ORDER BY v.name,v.id`, u.ID, u.ID)
	for _, r := range rows {
		root := s.roots[r["root"].(string)]
		if root == nil || root.Name() != r["location"] {
			continue
		}
		mask := int(r["rights"].(int64))
		if u.Admin {
			mask = All
		}
		if mask == 0 {
			continue
		}
		id := r["id"].(string)
		if len(out) > 0 && out[len(out)-1].ID == id {
			out[len(out)-1].Rights |= mask
			continue
		}
		out = append(out, volume{ID: id, Name: r["name"].(string), Quota: r["quota"].(int64), Rights: mask, Root: root})
	}
	if u.home != nil {
		home := *u.home
		if u.Admin {
			out = append(out, home)
		} else {
			out = append([]volume{home}, out...)
		}
	}
	return out
}
func (s *Server) access(u user, id string, rights int) volume {
	for _, v := range s.volumes(u) {
		if v.ID == id && v.Rights&rights == rights {
			return v
		}
	}
	fail(403, "Permission denied")
	return volume{}
}
func (s *Server) adminRoutes() {
	s.route("GET /api/v1/admin", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		s.rootsMu.RLock()
		defer s.rootsMu.RUnlock()
		volumes := s.rows("SELECT id,name,root,location,quota,enabled FROM volumes WHERE id NOT IN (SELECT vid FROM homes) ORDER BY name")
		for _, v := range volumes {
			v["available"] = s.roots[v["root"].(string)] != nil
			v["root"] = v["location"]
			delete(v, "location")
		}
		var origins []string
		if r.URL.Query().Get("pictures") == "1" {
			origins = s.pictureOrigins(u)
		}
		users := s.rows(`SELECT u.id,u.name,coalesce(p.username,'') username,p.picture,u.admin,u.disabled,u.subject IS NOT NULL oidc,l.bytes storageLimit,`+effectiveLimit+` effectiveLimit
 FROM users u LEFT JOIN user_limits l ON l.uid=u.id LEFT JOIN oidc_profiles p ON p.uid=u.id ORDER BY u.name,u.id`, s.settings.Load().DefaultStorageLimit)
		for _, row := range users {
			picture, _ := row["picture"].(string)
			if len(origins) == 0 || !slices.Contains(origins, pictureOrigin(picture)) {
				delete(row, "picture")
			}
		}
		respond(w, object{"users": users,
			"groups": s.rows("SELECT g.*,l.bytes storageLimit FROM groups g LEFT JOIN group_limits l ON l.gid=g.id ORDER BY name"), "members": s.rows("SELECT * FROM members"),
			"volumes": volumes, "grants": s.rows("SELECT * FROM grants")})
	})
	s.route("POST /api/v1/admin/{kind}", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		var in struct {
			ID, Name, Root, Password, Principal string
			Admin, Disabled, Remove, Confirm    bool
			Groups                              []string
			Quota                               int64
			Rights                              int
			StorageLimit                        json.RawMessage
		}
		decode(r, &in)
		in.Name = strings.TrimSpace(in.Name)
		kind := r.PathValue("kind")
		if kind == "volume" {
			require(in.Remove || in.Name != "" && len(in.Name) <= 255, 400, "Enter a volume name")
			id := s.changeVolume(volumeChange{in.ID, in.Name, in.Root, in.Quota, in.Disabled, in.Remove, in.Confirm})
			respond(w, object{"id": id})
			return
		}
		create := in.ID == ""
		if create {
			in.ID = token()
		}
		if !in.Remove && kind != "grant" && kind != "revoke" {
			require(in.Name != "" && len(in.Name) <= 255, 400, "Enter a name")
		}
		var hash string
		if in.Password != "" {
			hash = password(in.Password)
		}
		var limit *int64
		if in.StorageLimit != nil {
			require(json.Unmarshal(in.StorageLimit, &limit) == nil, 400, "Invalid storage limit")
			if limit != nil {
				validateLimit(*limit)
			}
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.tx(func(t *sql.Tx) {
			switch kind {
			case "revoke":
				run(t, "DELETE FROM sessions WHERE uid=?", in.ID)
			case "user":
				require(in.ID != u.ID || (!in.Remove && !in.Disabled && in.Admin), 400, "Keep your own administrator access")
				if in.Remove {
					run(t, "UPDATE uploads SET state='abandoned' WHERE uid=? AND state='active'", in.ID)
					run(t, "DELETE FROM users WHERE id=?", in.ID)
					delete(s.approved, in.ID)
					run(t, "DELETE FROM grants WHERE principal=?", in.ID)
					return
				}
				if create {
					require(hash != "", 400, "A local password is required")
					run(t, "INSERT INTO users(id,name,password) VALUES(?,?,?)", in.ID, in.Name, hash)
				}
				run(t, "UPDATE users SET disabled=? WHERE id=?", in.Disabled, in.ID)
				run(t, "UPDATE users SET name=?,admin=?,password=coalesce(nullif(?,''),password) WHERE id=? AND subject IS NULL", in.Name, in.Admin, hash, in.ID)
				if in.Disabled || hash != "" && !create {
					run(t, "DELETE FROM sessions WHERE uid=?", in.ID)
				}
				run(t, "DELETE FROM members WHERE uid=? AND gid IN (SELECT id FROM groups WHERE source='')", in.ID)
				for _, g := range in.Groups {
					run(t, "INSERT OR IGNORE INTO members SELECT ?,id FROM groups WHERE id=? AND source=''", in.ID, g)
				}
				if in.StorageLimit != nil {
					run(t, "DELETE FROM user_limits WHERE uid=?", in.ID)
					if limit != nil {
						run(t, "INSERT INTO user_limits VALUES(?,?)", in.ID, *limit)
					}
				}
			case "group":
				if in.Remove {
					run(t, "DELETE FROM grants WHERE principal IN (SELECT id FROM groups WHERE id=? AND source='')", in.ID)
					run(t, "DELETE FROM groups WHERE id=? AND source=''", in.ID)
				} else if create {
					run(t, "INSERT INTO groups(id,name) VALUES(?,?)", in.ID, in.Name)
				} else {
					run(t, "UPDATE groups SET name=? WHERE id=? AND source=''", in.Name, in.ID)
				}
				if !in.Remove && in.StorageLimit != nil {
					run(t, "DELETE FROM group_limits WHERE gid=?", in.ID)
					if limit != nil {
						run(t, "INSERT INTO group_limits VALUES(?,?)", in.ID, *limit)
					}
				}
			case "grant":
				var personal bool
				check(t.QueryRow("SELECT EXISTS(SELECT 1 FROM homes WHERE vid=?)", in.ID).Scan(&personal))
				require(!personal, 403, "Personal storage cannot be shared")
				require(in.Rights >= 0 && in.Rights <= All, 400, "Invalid rights")
				run(t, "INSERT OR REPLACE INTO grants VALUES(?,?,?)", in.ID, in.Principal, in.Rights)
			default:
				fail(404, "Unknown action")
			}
		})
		respond(w, object{"id": in.ID})
	})
}
