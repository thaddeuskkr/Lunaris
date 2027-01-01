package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"syscall"
	"time"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

type folderRule struct {
	Principal, Path string
	Rights          int
}

// A private drive can follow changes to individual server defaults. Limits
// form one group so a minimum and maximum can never come from different drafts.
type privateInheritance struct {
	Retention, Deduplication, Organize, Limits bool
}

type driveRules struct {
	Inherit                                                *privateInheritance `json:",omitempty"`
	Browsing                                               *browseOverrides
	SharePhotoFlags, SharePhotoTags                        bool
	Revision                                               int
	Retention                                              int
	Deduplication                                          string
	HideHidden                                             bool
	Folders                                                []folderRule
	MinSize, MaxSize, Free, MaxFiles, HourFiles, HourBytes int64
	Organize                                               string
	Live                                                   bool
}

func foldPath(p string) string {
	// ASCII is already normalized and its case fold is lowercase.
	for i := range len(p) {
		if p[i] >= 0x80 {
			return norm.NFC.String(cases.Fold().String(norm.NFD.String(p)))
		}
	}
	return strings.ToLower(p)
}

// Intersect only. A folder rule never grants access missing on the drive.
func (s *Server) applyRules(volumes []volume, u user) {
	if len(volumes) == 0 {
		return
	}
	var homeID string
	ids := make([]string, len(volumes))
	byID := make(map[string]*volume, len(volumes))
	for i := range volumes {
		if volumes[i].Personal {
			homeID = volumes[i].ID
		}
		ids[i] = volumes[i].ID
		byID[ids[i]] = &volumes[i]
	}
	// Upload chunk checks run this frequently. Read only rules for the
	// caller's visible drives, including at most one private drive.
	rules := s.rows(`SELECT d.value vid,r.config,EXISTS(
 SELECT 1 FROM retained h WHERE h.vid=d.value AND h.state='stored' AND h.expires>?
 AND (? OR h.actor=? OR h.vid=?)
 ) AS history FROM json_each(?) d LEFT JOIN drive_rules r ON r.vid=d.value
 WHERE r.vid IS NOT NULL OR d.value=?`, now(), u.Admin, u.ID, homeID, jsonText(ids), homeID)
	var principals map[string]bool
	for _, row := range rules {
		v := byID[row["vid"].(string)]
		if raw, ok := row["config"].(string); ok {
			check(json.Unmarshal([]byte(raw), &v.rules))
		} else {
			v.rules.Inherit = &privateInheritance{Retention: true, Deduplication: true, Organize: true, Limits: true}
		}
		v.RulesRevision = v.rules.Revision
		var base *browseOverrides
		if v.Personal {
			defaults := s.privateRules.Load()
			v.rules.applyPrivateDefaults(defaults.driveRules)
			base = defaults.Browsing
			v.RulesRevision += defaults.StorageRevision
		}
		v.Browsing = s.driveBrowsing(base, v.rules.Browsing)
		v.Retention = v.rules.Retention
		v.HasHistory = v.Retention > 0 || row["history"].(int64) != 0
		v.Live = v.rules.Live && !v.Personal
		if !u.Admin && !v.Personal {
			v.HiddenLocked = v.rules.HideHidden
			v.hide = v.HiddenLocked
			if len(v.rules.Folders) > 0 && principals == nil {
				principals = map[string]bool{u.ID: true}
				for _, gid := range s.textColumn("SELECT gid FROM members WHERE uid=?", u.ID) {
					principals[gid] = true
				}
			}
			for _, rule := range v.rules.Folders {
				if principals[rule.Principal] {
					rule.Path = foldPath(rule.Path)
					v.restricted = append(v.restricted, rule)
				}
			}
		}
	}
}

func (v volume) unrestricted() volume {
	v.restricted = nil
	v.hide = false
	v.required = 0
	return v
}

func (r folderRule) covers(folded string) bool {
	return withinPath(r.Path, folded)
}

func hiddenPath(p string) bool {
	return strings.HasPrefix(p, ".") || strings.Contains(p, "/.")
}

func (v volume) rightsAt(p string) int {
	rights := v.Rights
	if !v.hide && len(v.restricted) == 0 {
		return rights
	}
	// A viewer's display filter is relative to the shared root. Drive
	// restrictions still cover the full path, including its ancestors.
	if v.hide && (hiddenPath(p) || v.HiddenLocked && hiddenPath(v.prefix)) {
		return 0
	}
	if len(v.restricted) > 0 {
		if v.prefix != "" {
			p = path.Join(v.prefix, p)
		}
		p = foldPath(p)
		for _, rule := range v.restricted {
			if rule.covers(p) {
				rights &= rule.Rights
			}
		}
	}
	return rights
}

func (v volume) permits(p string, rights int) bool { return v.rightsAt(p)&rights == rights }

// Renaming or deleting an ancestor would otherwise bypass a restricted child.
func (v volume) checkTree(ctx context.Context, p string, rights int, exists bool) {
	if len(v.restricted) > 0 {
		prefix := foldPath(p) + "/"
		for _, r := range v.restricted {
			require(!strings.HasPrefix(r.Path, prefix) || r.Rights&rights == rights, 403, "Folder contains restricted paths")
		}
	}
	if exists && v.hide {
		v.unrestricted().walk(ctx, p, true, func(name string, _ fs.FileInfo) {
			require(v.permits(name, rights), 403, "Folder contains restricted paths")
		})
	}
}

// A write-only drop folder may allow moves. Moving an unreadable file,
// or its parent, into an unrestricted path must not grant access to it.
func (v volume) checkMove(src, dst string) {
	if len(v.restricted) == 0 {
		return
	}
	checkPath := func(from, to string) {
		const visibility = List | Read | Share
		require(v.rightsAt(to)&visibility&^v.rightsAt(from) == 0, 403, "Move would expose a restricted path")
	}
	checkPath(src, dst)
	prefix := foldPath(src) + "/"
	for _, rule := range v.restricted {
		if suffix, ok := strings.CutPrefix(rule.Path, prefix); ok {
			checkPath(rule.Path, path.Join(dst, suffix))
		}
	}
}

func (s *Server) ruleRoutes() {
	s.privateRuleRoutes()
	// Evaluate an unsaved grant and its applicable restrictions in isolation.
	// Never use the caller-supplied mask or principals to authorize a request.
	s.route("POST /api/v1/rules/preview", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		var in struct {
			Rights     int
			HideHidden bool
			Folders    []folderRule
		}
		decode(r, &in)
		require(in.Rights >= 0 && in.Rights <= All && len(in.Folders) <= 128, 400, "Invalid permission preview")
		v := volume{Rights: in.Rights, hide: in.HideHidden}
		for _, rule := range in.Folders {
			valid(rule.Path)
			require(rule.Path != "" && rule.Rights >= 0 && rule.Rights <= All, 400, "Invalid folder restriction")
			rule.Path = foldPath(rule.Path)
			v.restricted = append(v.restricted, rule)
		}
		rows := []object{}
		seen := map[string]bool{}
		for i, target := range v.restricted {
			if seen[target.Path] {
				continue
			}
			seen[target.Path] = true
			var sources []int
			for j, rule := range v.restricted {
				if rule.covers(target.Path) {
					sources = append(sources, j)
				}
			}
			p := in.Folders[i].Path
			rows = append(rows, object{"path": p, "rights": v.rightsAt(p), "sources": sources})
		}
		respond(w, rows)
	})
	// Preview a restriction without enumerating the folder or assigning file IDs.
	s.storageRoute("GET /api/v1/rules/target", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		q := r.URL.Query()
		v := s.access(u, q.Get("volume"), All)
		info := v.inspect(q.Get("path"), true)
		kind := "missing"
		if info != nil {
			kind = "file"
			if info.IsDir() {
				kind = "folder"
			}
		}
		respond(w, object{"kind": kind})
	})
	for _, method := range []string{"GET", "PUT"} {
		s.storageRoute(method+" /api/v1/rules", func(w http.ResponseWriter, r *http.Request, u user) {
			if method == "PUT" {
				s.mu.Lock()
				defer s.mu.Unlock()
			}
			v := s.access(u, r.URL.Query().Get("volume"), All)
			require(u.Admin || v.Personal, 403, "Drive administrator required")
			if method == "GET" {
				if v.rules.Deduplication == "" {
					v.rules.Deduplication = "automatic"
				}
				s.respondRules(w, v, v.rules)
				return
			}
			var draft rulesDraft
			decode(r, &draft)
			in := draft.driveRules
			if v.Personal {
				defaults := s.privateRules.Load()
				require(draft.Defaults == nil || draft.Defaults.Revision == defaults.Revision, 409, "Private file defaults changed. Reopen to refresh.")
				in.applyPrivateDefaults(defaults.driveRules)
			}
			s.validateRules(v, in)
			s.tx(func(t *sql.Tx) { storeRules(t, v.ID, &in) })
			if boundaryKey(sizeBoundaries(in)) != boundaryKey(sizeBoundaries(v.rules)) {
				s.refreshIndex(v.ID)
			}
			s.auditFile(v, u.ID, "Change drive rules", "", "")
			s.respondRules(w, v, in)
		})
	}
}

// Both entry points hold mu across revision checking and commit.
func (s *Server) validateRules(v volume, in driveRules) {
	require(in.Revision == v.rules.Revision, 409, "Drive rules changed. Reopen to refresh.")
	require(in.Inherit == nil || v.Personal, 400, "Only private drives can inherit private defaults")
	if in.Browsing != nil {
		in.Browsing.validate()
	}
	require(in.Retention >= 0 && in.Retention <= 3650, 400, "Enter a retention period of 0–3650 days")
	switch in.Deduplication {
	case "", "automatic", "hardlink", "disabled":
	default:
		fail(400, "Choose a deduplication mode")
	}
	if v.Personal {
		require(!in.SharePhotoFlags && !in.SharePhotoTags && !in.Live && !in.HideHidden && len(in.Folders) == 0, 400, "Sharing rules aren't available on personal drives")
	}
	require(in.Organize == "" || in.Organize == "month" || in.Organize == "day", 400, "Choose a date format")
	for _, n := range []int64{in.MinSize, in.MaxSize, in.Free, in.MaxFiles, in.HourFiles, in.HourBytes} {
		validateLimit(n)
	}
	require(in.MaxSize == 0 || in.MaxSize >= in.MinSize, 400, "Maximum size is below minimum")
	require(len(in.Folders) <= 128, 400, "Use up to 128 restrictions")
	if len(in.Folders) == 0 {
		return
	}
	// Resolve principals together, then validate in input order so a bad
	// path still takes precedence over an unknown principal on the same row.
	ids := make([]string, len(in.Folders))
	for i, rule := range in.Folders {
		ids[i] = rule.Principal
	}
	known := stringSet(s.textColumn(`WITH requested(id) AS (SELECT value FROM json_each(?))
 SELECT id FROM users WHERE id IN requested UNION SELECT id FROM groups WHERE id IN requested`, jsonText(ids)))
	for _, rule := range in.Folders {
		valid(rule.Path)
		require(!v.Personal && rule.Path != "" && rule.Rights >= 0 && rule.Rights <= All, 400, "Invalid folder restriction")
		require(known[rule.Principal], 400, "Choose an existing user or group")
	}
}

func storeRules(t *sql.Tx, vid string, in *driveRules) {
	if in.Deduplication == "" {
		in.Deduplication = "automatic"
	}
	in.Revision++
	run(t, "INSERT OR REPLACE INTO drive_rules VALUES(?,?)", vid, jsonText(in))
	if !in.Live {
		run(t, "DELETE FROM live_jobs WHERE id IN (SELECT id FROM uploads WHERE vid=?)", vid)
	}
}

func (s *Server) admitUpload(ctx context.Context, u user, v volume, size int64, except string) {
	require(size >= v.rules.MinSize, 413, "File below the minimum upload size")
	s.admitGrowth(ctx, u, v, size, except)
}

// The caller holds mu through the subsequent reservation. Count admissions
// even after cancellation so repeated aborted jobs cannot evade the limit.
func (s *Server) admitGrowth(ctx context.Context, u user, v volume, size int64, except string) {
	s.admitAllocated(ctx, u, v, size, except, -1, moveCredit{})
}

func (s *Server) admitAllocated(ctx context.Context, u user, v volume, size int64, except string, allocated int64, credit moveCredit) {
	logicalSize := size
	r := v.rules
	require(size >= 0 && (r.MaxSize == 0 || size <= r.MaxSize), 413, "Maximum upload size exceeded")
	if r.HourFiles > 0 || r.HourBytes > 0 {
		var count, bytes int64
		check(s.db.QueryRow("SELECT count(*),coalesce(sum(size),0) FROM admissions WHERE vid=? AND uid=? AND id<>? AND created>?", v.ID, u.ID, except, now()-3600).Scan(&count, &bytes))
		require((r.HourFiles == 0 || count < r.HourFiles) && (r.HourBytes == 0 || size <= r.HourBytes-bytes), 429, "Hourly upload limit reached")
	}
	if r.Free > 0 {
		dir := checked(v.Root.Open("."))
		defer dir.Close()
		pending := s.pendingDiskBytes(v.ID, except)
		var st syscall.Statfs_t
		check(syscall.Fstatfs(int(dir.Fd()), &st))
		free := int64(st.Bavail) * int64(st.Bsize)
		if allocated >= 0 {
			size = max(0, size-allocated)
		} else if except != "" {
			if file, e := v.Root.Lstat(job{ID: except}.part()); e == nil && file.IsDir() {
				// Extraction staging has already allocated all selected files.
				size = 0
			} else if e == nil {
				size = max(0, size-int64(file.Sys().(*syscall.Stat_t).Blocks)*512)
			}
		}
		require(free >= r.Free && size <= free-r.Free-pending, 507, "Drive free-space reserve reached")
	}
	s.quota(ctx, u, v, logicalSize, except, credit)
}

// Sample progress before free space. A concurrent copy's already written
// blocks reduce filesystem availability and must not be reserved again.
// Unlike uploads, local copies have no rows in parts.
func (s *Server) pendingDiskBytes(vid, except string) int64 {
	var pending int64
	check(s.db.QueryRow(`SELECT coalesce(sum(size-coalesce((SELECT sum(min(chunk,size-n*chunk)) FROM parts p WHERE p.id=j.id),0)),0)
 FROM uploads j WHERE vid=? AND id<>? AND state IN ('active','guest')`, vid, except).Scan(&pending))
	for id, c := range s.staging {
		if id != except && c.volume == vid {
			pending -= c.staged.Load()
		}
	}
	return max(0, pending)
}

func (v volume) organized(p string, at int64) string {
	layout := map[string]string{"month": "2006/01", "day": "2006/01/02"}[v.rules.Organize]
	if layout == "" {
		return p
	}
	return path.Join(path.Dir(p), time.Unix(at, 0).UTC().Format(layout), path.Base(p))
}
