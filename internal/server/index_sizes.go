package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"strings"
)

// Split a subtree only where a drive rule can deny List. An account's current
// group memberships decide which parts to include when reading a total.
func sizeBoundaries(rules driveRules) map[string]bool {
	var paths map[string]bool
	for _, rule := range rules.Folders {
		if rule.Rights&List == 0 {
			if paths == nil {
				paths = make(map[string]bool)
			}
			paths[foldPath(rule.Path)] = true
		}
	}
	return paths
}

func boundaryKey(paths map[string]bool) string {
	if len(paths) == 0 {
		return ""
	}
	return digest(jsonText(paths))
}

type sizeCounts struct {
	Bytes   int64 `json:"bytes"`
	Files   int   `json:"files"`
	Folders int   `json:"folders"`
}

func (n *sizeCounts) add(other sizeCounts) {
	n.Bytes += other.Bytes
	n.Files += other.Files
	n.Folders += other.Folders
}

// Each entry belongs to a single part. Descendants of a nested boundary
// remain behind both checks. Dotfiles are separate from ordinary entries
// even on drives that currently allow them.
type sizeParts struct {
	Open    sizeCounts
	Hidden  *sizeCounts           `json:",omitempty"`
	Guarded map[string]*sizeParts `json:",omitempty"`
}

func (p *sizeParts) add(name string, entry sizeCounts, child *sizeParts, boundaries map[string]bool) {
	if len(boundaries) != 0 && boundaries[foldPath(name)] {
		if p.Guarded == nil {
			p.Guarded = make(map[string]*sizeParts)
		}
		if child == nil {
			child = &sizeParts{}
		}
		child.Open.add(entry)
		p.Guarded[name] = child
		return
	}
	if strings.HasPrefix(name, ".") || strings.Contains(name, "/.") {
		if p.Hidden == nil {
			p.Hidden = new(sizeCounts)
		}
		p.Hidden.add(entry)
	} else {
		p.Open.add(entry)
	}
	if child == nil {
		return
	}
	p.Open.add(child.Open)
	if child.Hidden != nil {
		if p.Hidden == nil {
			p.Hidden = new(sizeCounts)
		}
		p.Hidden.add(*child.Hidden)
	}
	if len(child.Guarded) != 0 {
		if p.Guarded == nil {
			p.Guarded = make(map[string]*sizeParts)
		}
		for path, part := range child.Guarded {
			p.Guarded[path] = part
		}
	}
}

func (p *sizeParts) visible(v volume) sizeCounts {
	total := p.Open
	if !v.hide && p.Hidden != nil {
		total.add(*p.Hidden)
	}
	for path, child := range p.Guarded {
		if v.permits(path, List) {
			total.add(child.visible(v))
		}
	}
	return total
}

type indexedFolder struct {
	stamp string
	parts sizeParts
}

type sizeInventory struct {
	boundaries map[string]bool
	folders    map[string]*indexedFolder
	order      []string
	manualID   int64
	invalid    map[string]bool
}

// A write during inventory invalidates the ancestors' totals. A move or
// removal also invalidates everything under the old path. Keep the rest
// of the scan useful even on drives with continuous uploads.
func (tree *sizeInventory) invalidate(ancestors []string, path string, subtree bool) {
	if tree.invalid == nil {
		tree.invalid = make(map[string]bool)
	}
	for _, dir := range ancestors {
		// Presence excludes this folder, true also excludes descendants.
		tree.invalid[dir] = tree.invalid[dir] || (dir == path && subtree)
	}
}

func (tree *sizeInventory) stale(path string) bool {
	if len(tree.invalid) == 0 {
		return false
	}
	if _, changed := tree.invalid[path]; changed {
		return true
	}
	for prefix := range pathComponents(path) {
		if tree.invalid[prefix] {
			return true
		}
	}
	return false
}

func (s *Server) beginSizeInventory(vid, version string) *sizeInventory {
	var rules driveRules
	var raw string
	err := s.db.QueryRow("SELECT config FROM drive_rules WHERE vid=?", vid).Scan(&raw)
	if err != sql.ErrNoRows {
		check(err)
		check(json.Unmarshal([]byte(raw), &rules))
	}
	tree := &sizeInventory{
		boundaries: sizeBoundaries(rules),
		folders:    map[string]*indexedFolder{"": {stamp: version}},
		order:      []string{""},
	}
	// Manual totals may have been measured before the first inventory or
	// while an affected branch was waiting for its next scan.
	check(s.db.QueryRow("SELECT coalesce(max(id),0) FROM folder_sizes WHERE vid=?", vid).Scan(&tree.manualID))
	s.sizes.Lock()
	defer s.sizes.Unlock()
	if s.sizes.scans == nil {
		s.sizes.scans = make(map[string]*sizeInventory)
	}
	s.sizes.scans[vid] = tree
	return tree
}

func (tree *sizeInventory) observe(name, version string, st fs.FileInfo) {
	if st.IsDir() {
		tree.folders[name] = &indexedFolder{stamp: version}
		tree.order = append(tree.order, name)
		return
	}
	tree.folders[parent(name)].parts.add(name, sizeCounts{Bytes: st.Size(), Files: 1}, nil, tree.boundaries)
}

func (s *Server) endSizeInventory(vid string, tree *sizeInventory) {
	s.sizes.Lock()
	defer s.sizes.Unlock()
	if s.sizes.scans[vid] == tree {
		delete(s.sizes.scans, vid)
	}
}

// The walk visits parents before children. Fold children into their parent
// in reverse order, after saving their own totals without counting themselves.
func (s *Server) publishFolderSizes(ctx context.Context, conn *sql.Conn, vid string, tree *sizeInventory) {
	// Acquire SQLite's immediate write transaction under the same lock as
	// invalidation. A later mutation will delete its affected totals after
	// this transaction, without holding the cache lock for the whole pass.
	s.sizes.Lock()
	if s.sizes.scans[vid] != tree {
		s.sizes.Unlock()
		s.refreshIndex(vid)
		return
	}
	tx, err := conn.BeginTx(ctx, nil)
	// Detach the invalidation set before reading it without the lock.
	delete(s.sizes.scans, vid)
	s.sizes.Unlock()
	check(err)
	defer tx.Rollback()
	if len(tree.invalid) != 0 {
		s.refreshIndex(vid)
	}
	put, err := tx.Prepare(`INSERT INTO indexed_sizes(vid,path,stamp,policy,parts,measured) VALUES(?,?,?,?,?,?)
 ON CONFLICT(vid,path) DO UPDATE SET stamp=excluded.stamp,policy=excluded.policy,parts=excluded.parts,measured=excluded.measured
 WHERE indexed_sizes.stamp<>excluded.stamp OR indexed_sizes.policy<>excluded.policy OR indexed_sizes.parts<>excluded.parts`)
	check(err)
	defer put.Close()
	policy, measured := boundaryKey(tree.boundaries), now()
	for i := len(tree.order) - 1; i >= 0; i-- {
		path := tree.order[i]
		if tree.stale(path) {
			continue
		}
		folder := tree.folders[path]
		if len(path) <= 4096 {
			_, err = put.ExecContext(ctx, vid, path, folder.stamp, policy, jsonText(folder.parts), measured)
			check(err)
		}
		if path != "" {
			tree.folders[parent(path)].parts.add(path, sizeCounts{Folders: 1}, &folder.parts, tree.boundaries)
		}
	}
	run(tx, `DELETE FROM indexed_sizes WHERE vid=? AND path<>'' AND NOT EXISTS
 (SELECT 1 FROM file_index i WHERE i.vid=indexed_sizes.vid AND i.path=indexed_sizes.path AND i.dir=1)`, vid)
	// Replace earlier manual results atomically. Keep recalculations made
	// during the scan, which can be newer than our observations.
	if tree.manualID != 0 {
		run(tx, "DELETE FROM folder_sizes WHERE vid=? AND id<=?", vid, tree.manualID)
	}
	check(tx.Commit())
}
