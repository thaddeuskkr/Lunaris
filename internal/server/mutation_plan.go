package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
)

type conflictSide struct {
	Dir      bool  `json:"dir"`
	Size     int64 `json:"size"`
	Modified int64 `json:"modified"`
}
type fileConflict struct {
	WebDAVLocked bool         `json:"webdavLocked,omitempty"`
	Index        int          `json:"index"`
	Incoming     conflictSide `json:"incoming"`
	Existing     conflictSide `json:"existing"`
	Replace      bool         `json:"replace"`
	Pending      bool         `json:"pending"`
	identity     string
}
type mutationPlan struct {
	Proof     string         `json:"proof"`
	Conflicts []fileConflict `json:"conflicts"`
	Warnings  []string       `json:"warnings"`
}

func sideInfo(st fs.FileInfo) conflictSide {
	return conflictSide{st.IsDir(), st.Size(), st.ModTime().UnixMilli()}
}
func operationRights(op operation) (int, bool) {
	rights := map[string]int{"mkdir": Write, "create": Write, "copy": Read | Write, "move": Write | Move, "rename": Write | Move, "delete": Delete}[op.Op]
	require(rights > 0, 400, "Invalid action")
	cross := op.ToVolume != "" && op.ToVolume != op.Volume
	require(!op.NewFolder || op.Op == "move" && !cross && op.To != "", 400, "Choose a new folder on this drive")
	if cross {
		require(op.Op == "copy" || op.Op == "move", 400, "Only copy and move can change drives")
		rights = Read
		if op.Op == "move" {
			rights |= Write | Move | Delete
		}
	}
	return rights, cross
}

func destinationFor(op operation, p string) string {
	if op.restore != "" {
		return op.restore
	}
	if op.Op == "rename" {
		require(safeName(op.Name), 400, "Invalid name")
		return path.Join(parent(p), op.Name)
	}
	if op.Op == "mkdir" || op.Op == "create" {
		return p
	}
	return path.Join(op.To, path.Base(p))
}

// Boolean hints only. No owner, path, share identifier or label belonging to
// another account is sent to the caller. Include temporarily suspended links
// as they can regain access after a grant changes.
type linkLocations struct {
	folders, linked, public map[string]bool
}

func (s *Server) linkLocations(vid string) linkLocations {
	result := linkLocations{map[string]bool{}, map[string]bool{}, map[string]bool{}}
	var p, identity string
	var rights int
	var public bool
	for row := range s.query(`SELECT f.path,l.identity,g.rights,1 AS public FROM shares l JOIN files f ON l.fid=f.id JOIN share_permissions g ON l.id=g.share
 WHERE f.vid=? AND (l.expires=0 OR l.expires>?) UNION ALL
 SELECT f.path,m.identity,g.rights,1 FROM share_items m JOIN files f ON m.fid=f.id JOIN shares l ON l.id=m.share JOIN share_permissions g ON l.id=g.share
 WHERE f.vid=? AND (l.expires=0 OR l.expires>?) UNION ALL
 SELECT DISTINCT f.path,d.identity,?,0 FROM direct_shares d JOIN files f ON f.id=d.fid WHERE f.vid=?`, vid, now(), vid, now(), guestRead|guestGet, vid) {
		check(row.Scan(&p, &identity, &rights, &public))
		if strings.HasPrefix(identity, "dir:") && rights != guestWrite {
			result.folders[p] = true
			if public {
				result.public[p] = true
			}
		}
		markAncestors(result.linked, p)
	}
	return result
}
func (l linkLocations) contains(p string) bool {
	return insideFolder(l.folders, p)
}

// Paths are validated before indexing. Shared prefixes only need marking once.
func markAncestors(paths map[string]bool, p string) {
	for ; p != "" && !paths[p]; p = parent(p) {
		paths[p] = true
	}
}

func insideFolder(folders map[string]bool, p string) bool {
	if len(folders) == 0 {
		return false
	}
	for prefix := range pathComponents(p) {
		if prefix != "" && folders[prefix] {
			return true
		}
	}
	return false
}

func (s *Server) planFiles(w http.ResponseWriter, r *http.Request, u user) {
	op := readOp(r)
	rights, cross := operationRights(op)
	// A preview is optimistic. Submission and publication recheck the
	// selection, so a long writer need not hold up an unrelated review.
	v := s.access(u, op.Volume, rights)
	to := v
	if cross {
		to = s.access(u, op.ToVolume, Write)
	}
	plan := s.mutationPlan(r.Context(), u, v, to, op)
	// A transient lock must not invalidate the proof for Keep both or Skip.
	// Recheck any requested replacement under the mutation lock.
	for i := range plan.Conflicts {
		c := &plan.Conflicts[i]
		if c.Replace && s.davLocked(to, destinationFor(op, op.Paths[c.Index]), false) {
			c.Replace, c.WebDAVLocked = false, true
		}
	}
	respond(w, plan)
}

func (s *Server) mutationPlan(ctx context.Context, u user, v, to volume, op operation) mutationPlan {
	plan := mutationPlan{Conflicts: []fileConflict{}, Warnings: []string{}}
	hash := sha256.New()
	encode := json.NewEncoder(hash)
	check(encode.Encode([]any{u.ID, v.ID, to.ID, op.Op, op.To, op.Name, op.NewFolder, op.Paths, v.RulesRevision, to.RulesRevision}))
	sourceLinks := s.linkLocations(v.ID)
	targetLinks := sourceLinks
	var exposed, public, revoked, leave, changed bool
	if to.ID != v.ID {
		targetLinks = s.linkLocations(to.ID)
		// Identical drive grants with no path rules don't change the audience.
		changed = to.Personal != v.Personal || len(v.rules.Folders)+len(to.rules.Folders) > 0 || v.rules.HideHidden != to.rules.HideHidden ||
			s.exists(`SELECT principal FROM grants WHERE vid IN (?,?) GROUP BY principal HAVING count(*)<>2 OR min(rights)<>max(rights) LIMIT 1`, v.ID, to.ID)
	}
	pending := map[string]conflictSide{}
	for i, p := range op.Paths {
		check(ctx.Err())
		dest := destinationFor(op, p)
		valid(dest)
		if op.Op != "delete" && to.permits(dest, List) {
			if targetLinks.contains(parent(dest)) && (op.Op != "rename" || parent(p) != parent(dest)) {
				exposed = true
				public = public || insideFolder(targetLinks.public, parent(dest))
			}
		}
		if op.Op == "delete" || op.Op == "move" || op.Op == "rename" || op.Op == "copy" {
			if op.Op != "copy" && v.permits(p, List) {
				revoked = revoked || sourceLinks.linked[p] && (op.Op == "delete" || v.ID != to.ID)
				leave = leave || sourceLinks.contains(parent(p)) && (op.Op == "delete" || v.ID != to.ID || parent(p) != parent(dest))
			}
			if !changed && op.Op != "delete" && v.ID == to.ID && accessChanges(v, p, dest) {
				changed = true
			}
		}
		if op.Op != "copy" && op.Op != "move" {
			continue
		}
		// Do not turn a blind destination or unreadable source into a metadata probe.
		if !v.permits(p, List|Read) || !to.permits(dest, List|Read|Write) {
			continue
		}
		src := v.inspect(p, false)
		require(v.ID != to.ID || !containsDir(p, dest), 400, "Choose a different folder")
		existing := to.inspect(dest, true)
		other, prior := pending[dest]
		incoming := sideInfo(src)
		pending[dest] = incoming
		check(encode.Encode(linkIdentity(src)))
		if !prior && existing == nil {
			continue
		}
		entry := fileConflict{Index: i, Incoming: incoming, Existing: other, Pending: prior}
		if existing != nil {
			entry.Existing = sideInfo(existing)
			entry.identity = linkIdentity(existing)
			entry.Replace = !prior && !src.IsDir() && !existing.IsDir() && to.permits(dest, Delete) && !os.SameFile(src, existing)
			if targetLinks.linked[dest] {
				revoked = true
			}
		}
		check(encode.Encode(entry.identity))
		plan.Conflicts = append(plan.Conflicts, entry)
	}
	if public {
		plan.Warnings = append(plan.Warnings, "This destination has a public folder link. Guests may be able to see the new contents.")
	} else if exposed {
		plan.Warnings = append(plan.Warnings, "People this folder is shared with may see the new contents.")
	}
	if leave {
		plan.Warnings = append(plan.Warnings, "People with access to a shared folder may lose access to items removed from it.")
	}
	if revoked {
		plan.Warnings = append(plan.Warnings, "Removing or replacing shared items can revoke account access and invalidate public links, including links to entire selections.")
	}
	if changed {
		plan.Warnings = append(plan.Warnings, "The destination has different access rules. People may gain or lose access.")
	}
	check(encode.Encode(plan))
	plan.Proof = hex.EncodeToString(hash.Sum(nil))
	return plan
}

func accessChanges(v volume, src, dst string) bool {
	if v.rules.HideHidden && hiddenPath(src) != hiddenPath(dst) {
		return true
	}
	if len(v.rules.Folders) == 0 {
		return false
	}
	from, to := foldPath(src), foldPath(dst)
	fromPrefix, toPrefix := from+"/", to+"/"
	for _, rule := range v.rules.Folders {
		rule.Path = foldPath(rule.Path)
		if rule.covers(from) != rule.covers(to) || strings.HasPrefix(rule.Path, fromPrefix) || strings.HasPrefix(rule.Path, toPrefix) {
			return true
		}
	}
	return false
}
func nextFreeName(v volume, p string) string {
	ext := path.Ext(p)
	for n := 1; n <= 10000; n++ {
		candidate := fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(p, ext), n, ext)
		valid(candidate)
		require(v.permits(candidate, List|Write), 403, "Destination permission denied")
		if v.inspect(candidate, true) == nil {
			return candidate
		}
	}
	fail(409, "Choose a different name")
	return ""
}

// Stage and verify copies first. Only an explicitly confirmed regular file
// with the reviewed identity can be replaced. Never merge a folder implicitly.
func (s *Server) replaceItem(ctx context.Context, u user, from, to volume, p, dst, identity string, move bool) {
	s.guardPaths(ctx, from, p)
	s.guardPaths(ctx, to, dst)
	require(to.permits(dst, List|Read|Write|Delete), 403, "Replacement needs Delete access")
	src, old := from.inspect(p, false), to.inspect(dst, false)
	require(src.Mode().IsRegular() && old.Mode().IsRegular() && linkIdentity(old) == identity, 409, "Destination changed")
	require(!os.SameFile(src, old), 409, "Choose a different destination")
	s.guardDAV(to, dst, false)
	if move {
		s.guardDAV(from, p, false)
	}
	if from.ID == to.ID && move {
		from.checkMove(p, dst)
	}
	job := token()
	if to.Retention > 0 {
		if fileWork(ctx) != nil {
			s.pinSnapshot(job)
			defer delete(s.tasks.snapshots, job)
		}
		s.retainVersion(ctx, to, dst, old, u.ID, job)
		defer s.discardUnpublished(to, job)
	}
	publication := &replacement{job: job, identity: identity}
	defer s.resolveReplacement(to, job)
	if from.ID == to.ID && move {
		require(linkIdentity(from.inspect(p, false)) == linkIdentity(src), 409, "Source changed")
		fileWork(ctx).beginPublish(ctx)
		recordReplacement(s.db, to, publication, p, dst, src, u.ID, true)
		s.moveEntry(to, p, dst, publication)
		s.emitEvent(to, u.ID, "move", p, dst)
		return
	}
	s.transferTree(ctx, u, from, to, p, dst, src, move, publication)
}

type replacement struct{ job, identity string }

func publishEntry(t *sql.Tx, v volume, src, dst string, replace *replacement) {
	if replace == nil {
		renameNew(v, src, dst)
		return
	}
	require(linkIdentity(v.inspect(dst, false)) == replace.identity, 409, "Destination changed. Review the conflict again.")
	check(v.Root.Rename(src, dst))
	syncParents(v, src, dst)
	finishReplacement(t, v.ID, dst, replace.job)
}

func (plan mutationPlan) resolve(op operation) (map[int]string, map[int]fileConflict) {
	require(plan.Proof == op.Proof, 409, "Files or sharing changed. Review the operation again.")
	require(len(op.Decisions) == len(plan.Conflicts), 400, "Review every conflict")
	choices, conflicts := make(map[int]string, len(plan.Conflicts)), make(map[int]fileConflict, len(plan.Conflicts))
	for i, c := range plan.Conflicts {
		value := op.Decisions[i]
		require(value == "keep" || value == "skip" || value == "replace" && c.Replace, 400, "Invalid conflict choice")
		choices[c.Index], conflicts[c.Index] = value, c
	}
	return choices, conflicts
}
