package server

import (
	"database/sql"
	"errors"
	"net/http"
	"path"
	"slices"
	"strings"
)

const (
	directView = 1 << iota
	directEdit
	directMove
	directDelete
	directDelegate
	directUpload
	directAll = directView | directEdit | directMove | directDelete | directDelegate | directUpload
)

func allowedDirect(mask int) int {
	if mask&(List|Read|Share) != List|Read|Share {
		return 0
	}
	n := directView | directDelegate
	if mask&Write != 0 {
		n |= directUpload
	}
	if mask&(Write|Delete) == Write|Delete {
		n |= directEdit
	}
	if mask&(Write|Move) == Write|Move {
		n |= directMove
	}
	if mask&Delete != 0 {
		n |= directDelete
	}
	return n
}

func checkDirect(rights, available int, folder bool) {
	require(rights&^available == 0 && (rights&directView != 0 || rights == directUpload) && (folder || rights&directUpload == 0), 403, "You cannot grant those permissions.")
}

func (s *Server) directShareRoutes() {
	s.storageRoute("POST /api/v1/share-users", s.shareUsers)
	s.storageRoute("POST /api/v1/direct-shares", s.createDirectShares)
	s.storageRoute("GET /api/v1/direct-shares", s.directShares)
	s.storageRoute("PUT /api/v1/direct-shares/{id}", s.changeDirect)
	s.storageRoute("POST /api/v1/direct-shares/{id}/transfer", s.transferDirect)
	s.storageRoute("POST /api/v1/direct-shares/{id}/action", s.directAction)
	s.storageRoute("GET /api/v1/direct-shares/{id}/text", s.directText)
	s.storageRoute("PUT /api/v1/direct-shares/{id}/content", s.directWrite)
	s.route("DELETE /api/v1/direct-shares/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		s.mu.Lock()
		defer s.mu.Unlock()
		res := run(s.db, "DELETE FROM direct_shares WHERE id=? AND (uid=? OR via IN (SELECT id FROM direct_shares WHERE recipient=?))", r.PathValue("id"), u.ID, u.ID)
		require(rowsAffected(res) == 1, 404, "Share not found")
		s.audit(u.ID, "Stop sharing with account", "")
		respond(w, true)
	})
	s.sharedReadRoutes("/api/v1/direct-shares/{id}", func(pattern string, need int, fn func(http.ResponseWriter, *http.Request, guestTarget)) {
		s.storageRoute(pattern, func(w http.ResponseWriter, r *http.Request, u user) {
			s.withDirect(r.PathValue("id"), u, 0, func(g guestTarget) {
				require(g.link.permissions&need == need, 403, "Permission denied")
				fn(w, r, g)
			})
		})
	})
}

// Check both ends of a grant on every operation. Delegated grants can never
// exceed their parent's current rights or outlive it.
func (s *Server) withDirect(id string, u user, need int, fn func(guestTarget)) {
	var grant publicShare
	grant.id, grant.recipient = id, u.ID
	check(s.db.QueryRow(`SELECT d.uid,a.admin,d.fid,d.identity,
 CASE WHEN d.via IS NULL THEN d.rights ELSE d.rights & parent.rights & ?3 END
 FROM direct_shares d JOIN users a ON a.id=d.uid
 LEFT JOIN direct_shares parent ON parent.id=d.via LEFT JOIN users b ON b.id=parent.recipient
 WHERE d.id=?1 AND d.recipient=?2 AND a.disabled=0 AND (?4=0 OR a.subject IS NOT NULL)
 AND (d.via IS NULL OR (parent.rights & ?5 AND b.disabled=0 AND (?4=0 OR b.subject IS NOT NULL)))`,
		id, u.ID, directAll&^directDelegate, s.settings.Load().OIDC.Only, directDelegate).Scan(&grant.owner.ID, &grant.owner.Admin, &grant.fid, &grant.identity, &grant.direct))
	grant.owner.home = s.openHome(grant.owner.ID)
	if grant.owner.home != nil {
		defer grant.owner.home.Root.Close()
	}
	v, p, st := s.linkedItem(grant.owner, grant.fid, List|Read|Share)
	// An administrator sharing a folder cannot give a non-admin viewer
	// a way to switch on entries hidden by the drive.
	if !u.Admin && v.rules.HideHidden {
		require(!hiddenPath(p), 404, "Shared item unavailable")
		v.HiddenLocked, v.hide = true, true
	}
	require(linkIdentity(st) == grant.identity, 404, "Shared item unavailable")
	grant.direct &= allowedDirect(v.Rights)
	require(grant.direct != 0 && grant.direct&need == need, 403, "Permission denied")
	if grant.direct&directView != 0 {
		grant.permissions = guestGet | guestRead
	}
	if grant.direct&directUpload != 0 && st.IsDir() {
		grant.permissions |= guestWrite
	}
	fn(guestTarget{grant, v, p, st})
}

// readProfile can fall back to an email address or the provider subject.
// Don't publish those as display names to other accounts. Email-shaped
// usernames still work as exact search terms.
// Item details only need display profiles. Keep the address lookup, which
// groups email addresses across all accounts, for sharing and delivery.
const shareProfiles = `WITH profiles AS (
 SELECT u.id,u.disabled,u.subject IS NOT NULL oidc,
 CASE WHEN instr(u.name,'@') OR instr(u.subject,char(0)||u.name) THEN 'Account '||substr(u.id,1,8) ELSE u.name END name,
 CASE WHEN instr(p.username,'@') THEN '' ELSE coalesce(p.username,'') END username,
 p.picture,CASE WHEN instr(u.name,'@') THEN u.name END address,p.username handle
 FROM users u LEFT JOIN oidc_profiles p ON p.uid=u.id) `

const sharePeople = shareProfiles + `, people AS (
 SELECT p.*,coalesce(e.email,'') email FROM profiles p LEFT JOIN delivery_addresses e ON e.uid=p.id) `

// The list indicator and item details use the same sender and delegation checks.
// Start with the requested paths (CROSS JOIN avoids scanning every grant by
// this sender). Callers also check the current file identity and drive rights.
const activeDirectShares = `SELECT f.path,d.id,d.identity,d.recipient,
 CASE WHEN d.via IS NULL THEN d.rights ELSE d.rights & parent.rights & ~?4 END AS rights
 FROM files f CROSS JOIN direct_shares d ON d.fid=f.id AND d.uid=?1
 JOIN users recipient ON recipient.id=d.recipient
 LEFT JOIN direct_shares parent ON parent.id=d.via LEFT JOIN users delegator ON delegator.id=parent.recipient
 WHERE f.vid=?2 AND recipient.disabled=0 AND (?3=0 OR recipient.subject IS NOT NULL)
 AND (d.via IS NULL OR (parent.rights & ?4 AND delegator.disabled=0 AND (?3=0 OR delegator.subject IS NOT NULL)))`

// Require sharing authority before exposing account names and addresses.
func (s *Server) shareUsers(w http.ResponseWriter, r *http.Request, u user) {
	var in struct{ Item, Query, Via string }
	decode(r, &in)
	q := strings.TrimSpace(in.Query)
	require(q != "" && len(q) <= 255, 400, "Enter a username or email address")
	exclude := ""
	if in.Via != "" {
		s.withDirect(in.Via, u, directDelegate, func(g guestTarget) { exclude = g.link.owner.ID })
	} else {
		s.linkedItem(u, in.Item, List|Read|Share)
	}
	people := s.rows(sharePeople+`SELECT id,name,username,email,picture FROM people
 WHERE id<>?1 AND id<>?4 AND disabled=0 AND (?2=0 OR oidc=1) AND
 (email=?3 COLLATE NOCASE OR address=?3 COLLATE NOCASE OR handle=?3 COLLATE NOCASE OR name=?3 COLLATE NOCASE OR
 (length(?3)>=2 AND (instr(lower(name),lower(?3)) OR instr(lower(username),lower(?3)) OR instr(lower(email),lower(?3)))))
 ORDER BY email=?3 COLLATE NOCASE DESC, username=?3 COLLATE NOCASE DESC, name=?3 COLLATE NOCASE DESC, name COLLATE NOCASE,id LIMIT 12`, u.ID, s.settings.Load().OIDC.Only, q, exclude)
	s.filterPictures(r, u, people)
	respond(w, people)
}

type shareRequest struct {
	IDs, Recipients []string
	Rights          map[string]int
	Via             string
}

func (s *Server) createDirectShares(w http.ResponseWriter, r *http.Request, u user) {
	var in shareRequest
	decode(r, &in)
	require(len(in.Recipients) > 0 && len(in.Recipients) <= 50, 400, "Choose up to 50 accounts")
	s.mu.Lock()
	defer s.mu.Unlock()
	if in.Via != "" {
		require(len(in.IDs) == 0, 400, "Select a single received share.")
		s.withDirect(in.Via, u, directDelegate, func(g guestTarget) {
			s.grantDirect(w, u, g.link.owner.ID, in, g.drive, g.root, []shareMember{{id: g.link.fid, identity: g.link.identity}}, g.link.direct&^directDelegate)
		})
		return
	}
	require(len(in.IDs) > 0 && len(in.IDs) <= 5000/len(in.Recipients), 400, "Choose up to 5,000 item and recipient combinations")
	v, p, st := s.linkedItem(u, in.IDs[0], List|Read|Share)
	require(p != "", 400, "Select a file or folder")
	targets := []shareMember{{id: in.IDs[0], p: p, identity: linkIdentity(st)}}
	if len(in.IDs) > 1 {
		targets = s.newSelection(v, in.IDs)
	}
	available := directAll
	for _, target := range targets {
		available &= allowedDirect(v.rightsAt(target.p))
	}
	s.grantDirect(w, u, u.ID, in, v, p, targets, available)
}

func (s *Server) grantDirect(w http.ResponseWriter, u user, owner string, in shareRequest, v volume, p string, targets []shareMember, available int) {
	at := now()
	queued, added := 0, 0
	s.tx(func(t *sql.Tx) {
		var count int
		check(t.QueryRow(`SELECT count(*) FROM users WHERE id IN (SELECT value FROM json_each(?))
  AND id NOT IN (?,?) AND disabled=0 AND (?=0 OR subject IS NOT NULL)`, jsonText(in.Recipients), owner, u.ID, s.settings.Load().OIDC.Only).Scan(&count))
		require(count == len(in.Recipients), 400, "Choose distinct, active accounts other than your own")
		cfg := s.mailSettings(t)
		for _, recipient := range in.Recipients {
			rights, ok := in.Rights[recipient]
			if !ok {
				rights = directView
			}
			checkDirect(rights, available, len(targets) == 1 && strings.HasPrefix(targets[0].identity, "dir:"))
			batch := token()
			sent, created := false, false
			for _, target := range targets {
				var prior, identity string
				err := t.QueryRow("SELECT id,identity FROM direct_shares WHERE uid=? AND fid=? AND recipient=?", owner, target.id, recipient).Scan(&prior, &identity)
				if err == nil {
					if identity == target.identity {
						continue
					}
					run(t, "DELETE FROM direct_shares WHERE id=?", prior)
				} else if !errors.Is(err, sql.ErrNoRows) {
					check(err)
				}
				id := token()
				run(t, `INSERT INTO direct_shares(id,uid,recipient,fid,identity,created,rights,via) VALUES(?,?,?,?,?,?,?,nullif(?,''))`, id, owner, recipient, target.id, target.identity, at, rights, in.Via)
				created = true
				if enqueueMail(t, cfg, batch, id, "share") {
					sent = true
				}
			}
			if sent {
				queued++
			}
			if created {
				added++
			}
		}
	})
	if queued > 0 {
		s.signalMail()
	}
	s.auditFile(v, u.ID, "Share with accounts", p, "")
	respond(w, object{"added": added, "queued": queued})
}

func (s *Server) changeDirect(w http.ResponseWriter, r *http.Request, u user) {
	var in struct{ Rights int }
	decode(r, &in)
	id := r.PathValue("id")
	s.mu.Lock()
	defer s.mu.Unlock()
	var fid, identity string
	check(s.db.QueryRow("SELECT fid,identity FROM direct_shares WHERE id=? AND uid=?", id, u.ID).Scan(&fid, &identity))
	v, p, st := s.linkedItem(u, fid, List|Read|Share)
	require(linkIdentity(st) == identity, 409, "Shared item changed.")
	checkDirect(in.Rights, allowedDirect(v.Rights), st.IsDir())
	s.tx(func(t *sql.Tx) {
		run(t, "UPDATE direct_shares SET rights=?,via=NULL WHERE id=?", in.Rights, id)
		if in.Rights&directView == 0 {
			run(t, "DELETE FROM shared_library WHERE direct=?", id)
			run(t, "DELETE FROM ownership_offers WHERE share=?", id)
			run(t, "DELETE FROM share_mail WHERE share=? AND kind='transfer'", id)
		}
		if in.Rights&directDelegate == 0 {
			run(t, "DELETE FROM direct_shares WHERE via=?", id)
		} else {
			run(t, "DELETE FROM direct_shares WHERE via=? AND (rights & ?)=0", id, in.Rights)
			run(t, "UPDATE direct_shares SET rights=rights & ? WHERE via=?", in.Rights, id)
		}
	})
	s.auditFile(v, u.ID, "Change direct permissions", p, "")
	respond(w, true)
}

func (s *Server) directShares(w http.ResponseWriter, r *http.Request, u user) {
	q := r.URL.Query()
	sent := q.Get("sent") == "1"
	filter := "d.recipient=? AND a.disabled=0 AND (?=0 OR a.subject IS NOT NULL) AND (d.via IS NULL OR (delegator.disabled=0 AND (?=0 OR delegator.subject IS NOT NULL)))"
	args := []any{u.ID, s.settings.Load().OIDC.Only, s.settings.Load().OIDC.Only}
	if sent {
		filter = "d.uid=?"
		args = []any{u.ID}
		if via := q.Get("via"); via != "" {
			filter = "parent.recipient=? AND d.via=?"
			args = append(args, via)
		} else if item := q.Get("item"); item != "" {
			filter += " AND d.fid=?"
			args = append(args, item)
		}
	}
	rows := s.rows(sharePeople+`SELECT d.id,d.uid,d.recipient,d.created,d.identity,f.path,f.vid,a.admin,
 d.rights,d.via IS NOT NULL delegated,offer.share IS NOT NULL pending,
 EXISTS(SELECT 1 FROM shared_library sf WHERE sf.kind='favourites' AND sf.direct=d.id AND sf.uid=d.recipient AND sf.fid=d.fid) favourite,
 b.name,b.username,b.email,b.picture
 FROM direct_shares d JOIN files f ON f.id=d.fid JOIN users a ON a.id=d.uid
 LEFT JOIN direct_shares parent ON d.via=parent.id LEFT JOIN users delegator ON delegator.id=parent.recipient
 LEFT JOIN ownership_offers offer ON offer.share=d.id
 JOIN people b ON b.id=CASE WHEN ? THEN d.recipient ELSE coalesce(parent.recipient,d.uid) END WHERE `+filter+" ORDER BY d.uid,d.created DESC,d.id", append([]any{sent}, args...)...)
	s.filterPictures(r, u, rows)
	result := []object{}
	// Open at most one sender's private root at a time. Never send its path,
	// file IDs or sibling grants to the recipient, even for unavailable items.
	for len(rows) > 0 {
		group := rows[:1]
		for len(group) < len(rows) && rows[len(group)]["uid"] == group[0]["uid"] {
			group = rows[:len(group)+1]
		}
		rows = rows[len(group):]
		owner := user{ID: group[0]["uid"].(string), Admin: group[0]["admin"].(int64) != 0}
		items := s.directShareGroup(owner, group, sent, u.Admin)
		if sent && owner.ID != u.ID {
			for _, item := range items {
				if item["name"] != nil {
					item["location"] = item["name"]
				}
				item["canTransfer"] = false
			}
		}
		result = append(result, items...)
	}
	slices.SortStableFunc(result, func(a, b object) int { return int(b["created"].(int64) - a["created"].(int64)) })
	respond(w, result)
}

func (s *Server) directShareGroup(owner user, group []object, sent, admin bool) []object {
	owner.home = s.openHome(owner.ID)
	if owner.home != nil {
		defer owner.home.Root.Close()
	}
	drives := s.volumesByID(owner)
	out := []object{}
	for _, row := range group {
		person := object{"name": row["name"], "username": row["username"], "email": row["email"]}
		if picture, ok := row["picture"]; ok {
			person["picture"] = picture
		}
		item := object{"id": row["id"], "created": row["created"], "person": person}
		item["pending"] = row["pending"].(int64) != 0
		item["delegated"] = row["delegated"].(int64) != 0
		item["rights"] = row["rights"]
		if sent {
			item["recipient"] = row["recipient"]
		}
		v, ok := drives[row["vid"].(string)]
		p, identity := row["path"].(string), row["identity"].(string)
		if !sent && !admin && v.rules.HideHidden && hiddenPath(p) {
			continue
		}
		if ok && shareAvailable(v, p, identity, false) != 0 {
			available := allowedDirect(v.rightsAt(p))
			if !strings.HasPrefix(identity, "dir:") {
				available &^= directUpload
			}
			if !sent && int(row["rights"].(int64))&available == 0 {
				continue
			}
			if sent {
				item["available"] = available
				item["canTransfer"] = int(row["rights"].(int64))&directView != 0 && s.canTransfer(owner, v, p, strings.HasPrefix(identity, "dir:"))
			} else {
				item["rights"] = int(row["rights"].(int64)) & available
				item["favourite"] = row["favourite"].(int64) != 0
			}
			item["name"] = path.Base(p)
			item["folder"] = strings.HasPrefix(identity, "dir:")
			if sent {
				item["location"] = path.Join(v.Name, p)
			}
		} else if !sent {
			continue
		}
		out = append(out, item)
	}
	return out
}
