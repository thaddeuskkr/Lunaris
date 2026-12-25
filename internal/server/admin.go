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
			root := s.roots[v["root"].(string)]
			v["available"] = root != nil && root.Name() == v["location"]
			v["root"] = v["location"]
			delete(v, "location")
		}
		var origins []string
		if r.URL.Query().Get("pictures") == "1" {
			origins = s.pictureOrigins(u)
		}
		defaultLimit := s.settings.Load().DefaultStorageLimit
		users := s.rows(`SELECT u.id,u.name,coalesce(p.username,'') username,p.picture,u.admin,u.disabled,u.subject IS NOT NULL oidc,l.bytes storageLimit,`+effectiveLimit+` effectiveLimit
 FROM users u LEFT JOIN user_limits l ON l.uid=u.id LEFT JOIN oidc_profiles p ON p.uid=u.id ORDER BY u.name,u.id`, defaultLimit)
		for _, row := range users {
			picture, _ := row["picture"].(string)
			if len(origins) == 0 || !slices.Contains(origins, pictureOrigin(picture)) {
				delete(row, "picture")
			}
		}
		respond(w, object{"users": users, "defaultStorageLimit": defaultLimit,
			"groups": s.rows("SELECT g.*,l.bytes storageLimit FROM groups g LEFT JOIN group_limits l ON l.gid=g.id ORDER BY name"), "members": s.rows("SELECT * FROM members"),
			"volumes": volumes, "grants": s.rows("SELECT * FROM grants")})
	})
	s.route("POST /api/v1/admin/{kind}", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		var in struct {
			ID, Name, Root, Password, Principal string
			Admin, Disabled, Remove, Confirm    bool
			Groups                              []string
			AddMembers, RemoveMembers           []string
			Quota                               int64
			Rights                              int
			ExpectedRights                      *int
			StorageLimit                        json.RawMessage
		}
		decode(r, &in)
		in.Name = strings.TrimSpace(in.Name)
		kind := r.PathValue("kind")
		if len(in.AddMembers)+len(in.RemoveMembers) > 0 {
			require(kind == "group" && !in.Remove, 400, "Only local groups can change membership")
		}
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
				if len(in.AddMembers)+len(in.RemoveMembers) > 0 {
					editMembers(t, in.ID, in.AddMembers, in.RemoveMembers)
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
				var exists bool
				check(t.QueryRow(`SELECT EXISTS(SELECT 1 FROM volumes WHERE id=?) AND
 (EXISTS(SELECT 1 FROM users WHERE id=?) OR EXISTS(SELECT 1 FROM groups WHERE id=?))`, in.ID, in.Principal, in.Principal).Scan(&exists))
				require(exists, 404, "Volume, user or group no longer exists")
				if in.ExpectedRights != nil {
					var current int
					check(t.QueryRow("SELECT coalesce((SELECT rights FROM grants WHERE vid=? AND principal=?),0)", in.ID, in.Principal).Scan(&current))
					// Retrying a committed request after a lost response is safe.
					require(current == *in.ExpectedRights || current == in.Rights, 409, "Permissions changed. Review the latest access before saving again.")
				}
				run(t, "INSERT OR REPLACE INTO grants VALUES(?,?,?)", in.ID, in.Principal, in.Rights)
			default:
				fail(404, "Unknown action")
			}
		})
		if kind == "grant" {
			respond(w, object{"id": in.ID, "principal": in.Principal, "rights": in.Rights})
		} else {
			respond(w, object{"id": in.ID})
		}
	})
}

// Apply only reviewed changes. Memberships added elsewhere between opening and
// saving the group must survive, and provider-owned groups cannot be edited.
func editMembers(t *sql.Tx, gid string, add, remove []string) {
	var source string
	check(t.QueryRow("SELECT source FROM groups WHERE id=?", gid).Scan(&source))
	require(source == "", 403, "OpenID Connect controls this group’s membership")
	seen := make(map[string]bool)
	for _, uid := range add {
		require(!seen[uid], 400, "Duplicate membership change")
		seen[uid] = true
		var exists bool
		check(t.QueryRow("SELECT EXISTS(SELECT 1 FROM users WHERE id=?)", uid).Scan(&exists))
		require(exists, 409, "An account no longer exists. Reopen the group and review its members.")
		run(t, "INSERT OR IGNORE INTO members(uid,gid) VALUES(?,?)", uid, gid)
	}
	for _, uid := range remove {
		require(!seen[uid], 400, "Duplicate membership change")
		seen[uid] = true
		run(t, "DELETE FROM members WHERE uid=? AND gid=?", uid, gid)
	}
}
