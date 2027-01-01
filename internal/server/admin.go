package server

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"os"
	"strings"
)

const (
	List = 1 << iota
	Read
	Write
	Delete
	Share
	Move
	All = List | Read | Write | Delete | Share | Move
)

type volume struct {
	ID, Name      string
	Quota         int64
	Personal      bool
	Rights        int
	WebDAVPath    string           `json:",omitempty"`
	SFTPPath      string           `json:",omitempty"`
	HasHistory    bool             `json:",omitempty"`
	Retention     int              `json:",omitempty"`
	RulesRevision int              `json:",omitempty"`
	Live          bool             `json:",omitempty"`
	HiddenLocked  bool             `json:",omitempty"`
	Browsing      *BrowseDefaults  `json:",omitempty"`
	OwnerBrowsing *browseOverrides `json:",omitempty"`
	privateOwner  string
	required      int
	davTokens     map[string]bool // Verified for this WebDAV mutation only.
	markAccess    *shareMarkAccess
	prefix        string
	rules         driveRules
	restricted    []folderRule
	hide          bool
	Root          *os.Root `json:"-"`
}

func (s *Server) volumes(u user) []volume {
	return s.volumesFor(u, "")
}

func (s *Server) volumesByID(u user) map[string]volume {
	volumes := s.volumes(u)
	drives := make(map[string]volume, len(volumes))
	for _, v := range volumes {
		drives[v.ID] = v
	}
	return drives
}

// Single-drive requests (including every transfer chunk) only need the
// selected drive's grants, mount and rules. Keep the full list in name order.
func (s *Server) volumesFor(u user, only string) []volume {
	out := []volume{}
	query := `SELECT v.id,v.name,v.root,v.location,v.quota,coalesce(g.rights,0) rights,coalesce(m.marker,'') marker
 FROM volumes v LEFT JOIN storage_markers m ON m.location=v.location
 LEFT JOIN grants g ON v.id=g.vid AND (g.principal=? OR g.principal IN (SELECT gid FROM members WHERE uid=?))
 WHERE v.enabled=1 AND v.id NOT IN (SELECT vid FROM homes)`
	args := []any{u.ID, u.ID}
	if only != "" {
		query += " AND v.id=?"
		args = append(args, only)
	} else {
		query += " ORDER BY v.name,v.id"
	}
	var rows []object
	if only == "" || u.home == nil || u.home.ID != only {
		rows = s.rows(query, args...)
	}
	for _, r := range rows {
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
		root := s.roots[r["root"].(string)]
		if root == nil {
			continue
		}
		if !mounted(root, r["location"].(string), r["marker"].(string)) {
			require(only == "", 409, "Storage disconnected")
			continue
		}
		out = append(out, volume{ID: id, Name: r["name"].(string), Quota: r["quota"].(int64), Rights: mask, Root: root})
	}
	if u.home != nil && (only == "" || u.home.ID == only) {
		home := *u.home
		if u.Admin {
			out = append(out, home)
		} else {
			out = append([]volume{home}, out...)
		}
	}
	s.applyRules(out, u)
	if u.device != nil {
		out = u.device.filter(out)
	}
	return out
}
func (s *Server) access(u user, id string, rights int) volume {
	for _, v := range s.volumesFor(u, id) {
		if v.ID == id && v.Rights&rights == rights {
			v.required = rights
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
		volumes := s.rows(`SELECT v.id,v.name,v.root,v.location,v.quota,v.enabled,r.config,coalesce(m.marker,'') marker FROM volumes v
 LEFT JOIN storage_markers m ON m.location=v.location
 LEFT JOIN drive_rules r ON v.id=r.vid WHERE v.id NOT IN (SELECT vid FROM homes) ORDER BY v.name`)
		for _, v := range volumes {
			root := s.roots[v["root"].(string)]
			location := v["location"].(string)
			v["available"] = mounted(root, location, v["marker"].(string))
			delete(v, "marker")
			v["root"] = v["location"]
			delete(v, "location")
			if config, ok := v["config"].(string); ok {
				var rules driveRules
				check(json.Unmarshal([]byte(config), &rules))
				v["folderRules"], v["hideHidden"] = rules.Folders, rules.HideHidden
			}
			delete(v, "config")
		}
		defaultLimit := s.settings.Load().DefaultStorageLimit
		users := s.rows(`SELECT u.id,u.name,coalesce(p.username,'') username,e.email,p.picture,u.admin,u.disabled,u.subject IS NOT NULL oidc,l.bytes storageLimit,coalesce(x.base,'') personalBase,coalesce(x.custom,0) personalOverride,h.vid IS NOT NULL hasHome,coalesce(b.upload,0) uploadLimit,coalesce(b.download,0) downloadLimit,`+effectiveLimit+` effectiveLimit
 FROM users u LEFT JOIN home_locations x ON x.uid=u.id LEFT JOIN homes h ON h.uid=u.id
 LEFT JOIN user_limits l ON l.uid=u.id LEFT JOIN bandwidth_limits b ON b.uid=u.id LEFT JOIN oidc_profiles p ON p.uid=u.id LEFT JOIN local_emails e ON e.uid=u.id ORDER BY u.name,u.id`, defaultLimit)
		for _, row := range users {
			if row["email"] == nil {
				delete(row, "email")
			}
		}
		s.filterPictures(r, u, users)
		respond(w, object{"users": users, "defaultStorageLimit": defaultLimit, "personalBase": s.personalBase(), "storageBase": s.Config.StorageBase,
			"groups": s.rows("SELECT g.*,l.bytes storageLimit FROM groups g LEFT JOIN group_limits l ON l.gid=g.id ORDER BY name"), "members": s.rows("SELECT * FROM members"),
			"volumes": volumes, "grants": s.rows("SELECT * FROM grants")})
	})
	s.route("POST /api/v1/admin/{kind}", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		var in struct {
			ID, Name, Root, Password, Principal                 string
			Email                                               *string
			Admin, Disabled, Remove, Confirm                    bool
			Groups                                              []string
			AddMembers, RemoveMembers                           []string
			Quota                                               int64
			Rights                                              int
			ExpectedRights                                      *int
			Rules                                               *driveRules
			PersonalBase, ExpectedPersonalBase, ExpectedDefault *string
			ExpectedHomes                                       *int
			StorageLimit                                        json.RawMessage
			UploadLimit, DownloadLimit                          *int
		}
		decode(r, &in)
		in.Name = strings.TrimSpace(in.Name)
		kind := r.PathValue("kind")
		for _, rate := range []*int{in.UploadLimit, in.DownloadLimit} {
			if rate != nil {
				require(kind == "user" && (*rate == 0 || *rate >= 32 && *rate <= 1048576), 400, "Use 0 or a limit of 32–1,048,576 KiB/s per user")
			}
		}
		if len(in.AddMembers)+len(in.RemoveMembers) > 0 {
			require(kind == "group" && !in.Remove, 400, "Only local groups can change membership")
		}
		require(in.PersonalBase == nil || kind == "user" && !in.Remove, 400, "Only accounts can override private storage")
		if kind == "private-storage" {
			change := s.prepareHomeChange("", false, in.Root, in.ExpectedPersonalBase, nil, in.ExpectedHomes, in.Confirm)
			job := change.apply(r, u.ID, nil, func() { s.audit(u.ID, "Change default private storage", "") })
			if job != "" {
				acceptedMove(w, job, "")
			} else {
				respond(w, object{"personalBase": change.dest.root.Name(), "moved": 0})
			}
			return
		}
		if kind == "volume" {
			require(in.Remove || in.Name != "" && len(in.Name) <= 255, 400, "Enter a volume name")
			id := s.changeVolume(volumeChange{in.ID, in.Name, in.Root, in.Quota, in.Disabled, in.Remove, in.Confirm, in.Rules})
			s.auditAdmin(u.ID, kind, in.ID, in.Name, in.ID == "", in.Remove)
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
			hash = s.settings.Load().PasswordPolicies.Accounts.hash(in.Password)
			in.Password = ""
		}
		var limit *int64
		if in.StorageLimit != nil {
			require(json.Unmarshal(in.StorageLimit, &limit) == nil, 400, "Invalid storage limit")
			if limit != nil {
				validateLimit(*limit)
			}
		}
		if kind == "user" {
			require(in.ID != u.ID || (!in.Remove && !in.Disabled && in.Admin), 400, "Keep your own administrator access")
			if in.Email != nil {
				address := strings.TrimSpace(*in.Email)
				in.Email = &address
			}
			save := func(t *sql.Tx) {
				if in.Remove {
					run(t, "UPDATE uploads SET state='abandoned' WHERE uid=? AND state='active'", in.ID)
					run(t, "DELETE FROM home_locations WHERE uid=? AND uid NOT IN (SELECT uid FROM homes)", in.ID)
					run(t, "DELETE FROM users WHERE id=?", in.ID)
					delete(s.approved, in.ID)
					delete(s.accountTotals, in.ID)
					run(t, "DELETE FROM grants WHERE principal=?", in.ID)
					return
				}
				if create {
					require(hash != "", 400, "A local password is required")
					run(t, "INSERT INTO users(id,name,password) VALUES(?,?,?)", in.ID, in.Name, hash)
				}
				if in.Email != nil {
					var local bool
					check(t.QueryRow("SELECT subject IS NULL FROM users WHERE id=?", in.ID).Scan(&local))
					require(local, 400, "Your identity provider manages this email address")
					uniqueAddress(t, in.ID, *in.Email)
					run(t, "DELETE FROM local_emails WHERE uid=?", in.ID)
					if *in.Email != "" {
						run(t, "INSERT INTO local_emails(uid,email) VALUES(?,?)", in.ID, *in.Email)
					}
				}
				if in.UploadLimit != nil || in.DownloadLimit != nil {
					run(t, `INSERT INTO bandwidth_limits(uid,upload,download) VALUES(?1,coalesce(?2,0),coalesce(?3,0))
ON CONFLICT(uid) DO UPDATE SET upload=coalesce(?2,upload),download=coalesce(?3,download)`, in.ID, in.UploadLimit, in.DownloadLimit)
				}
				run(t, "UPDATE users SET disabled=? WHERE id=?", in.Disabled, in.ID)
				run(t, "UPDATE users SET name=?,admin=?,password=coalesce(nullif(?,''),password) WHERE id=? AND subject IS NULL", in.Name, in.Admin, hash, in.ID)
				if in.Disabled || hash != "" && !create {
					run(t, "DELETE FROM sessions WHERE uid=?", in.ID)
					run(t, "DELETE FROM app_passwords WHERE uid=?", in.ID)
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
			}
			after := func() {
				if in.Remove {
					s.bandwidth.Delete(in.ID)
				} else if in.UploadLimit != nil || in.DownloadLimit != nil {
					s.reloadRates(in.ID)
				}
				s.auditAdmin(u.ID, kind, in.ID, in.Name, create, in.Remove)
			}
			if in.PersonalBase != nil {
				change := s.prepareHomeChange(in.ID, create, *in.PersonalBase, in.ExpectedPersonalBase, in.ExpectedDefault, nil, in.Confirm)
				if job := change.apply(r, u.ID, save, after); job != "" {
					acceptedMove(w, job, in.ID)
					return
				}
			} else {
				s.mu.Lock()
				defer s.mu.Unlock()
				moving := s.moving.Load()
				require(moving == nil || !moving.affected[in.ID], 409, "Private storage is being moved. Try again when the move finishes.")
				s.tx(save)
				after()
			}
			respond(w, object{"id": in.ID})
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.tx(func(t *sql.Tx) {
			switch kind {
			case "revoke":
				run(t, "DELETE FROM sessions WHERE uid=?", in.ID)
				run(t, "DELETE FROM app_passwords WHERE uid=?", in.ID)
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
			var target string
			check(s.db.QueryRow("SELECT name||' / '||coalesce((SELECT name FROM users WHERE id=?1),(SELECT name FROM groups WHERE id=?1))||' · '||?2 FROM volumes WHERE id=?3", in.Principal, accessNames(in.Rights), in.ID).Scan(&target))
			s.audit(u.ID, "Change access", target)
			respond(w, object{"id": in.ID, "principal": in.Principal, "rights": in.Rights})
		} else {
			s.auditAdmin(u.ID, kind, in.ID, in.Name, create, in.Remove)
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
