package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"io/fs"
	"net/http"
	"sync"
)

// Display totals only. Quotas and mutation checks use independent measurements.
type sizeSummary struct {
	sizeCounts
	Measured int64 `json:"measured"`
}

func (v volume) sizeVisibility() string {
	// Only denied List access affects which files contribute to a total.
	var visibility struct {
		Hide  bool
		Rules []folderRule
	}
	visibility.Hide = v.hide
	for _, rule := range v.restricted {
		if rule.Rights&List == 0 {
			visibility.Rules = append(visibility.Rules, folderRule{Path: rule.Path})
		}
	}
	return jsonText(visibility)
}

// Only in-flight walks live in memory. A write cancels publication of an
// overlapping walk without holding a lock during filesystem I/O.
type folderSizes struct {
	sync.Mutex
	pending map[folderSizeKey]*sizeSummary
	scans   map[string]*sizeInventory
}

type folderSizeKey struct {
	vid, path, uid string
}

func (s *Server) invalidateFolderSizes(vid, p string) {
	c := &s.sizes
	c.Lock()
	defer c.Unlock()
	s.dropFolderSizes(vid, p, true)
}

// Called under sizes.Lock. A recalculation can reveal a change anywhere in p,
// so discard its old total and its ancestors but keep measured children.
func (s *Server) dropFolderSizes(vid, p string, subtree bool) {
	for k := range s.sizes.pending {
		if k.vid == vid && (k.path == "" || withinPath(k.path, p) || subtree && withinPath(p, k.path)) {
			delete(s.sizes.pending, k)
		}
	}
	// Exact ancestors plus the component-bounded subtree for moves/removals.
	ancestors := []string{""}
	for d := range pathComponents(p) {
		ancestors = append(ancestors, d)
	}
	if tree := s.sizes.scans[vid]; tree != nil {
		tree.invalidate(ancestors, p, subtree)
	}
	s.tx(func(t *sql.Tx) {
		for _, table := range []string{"folder_sizes", "indexed_sizes"} {
			run(t, `DELETE FROM `+table+` WHERE vid=? AND path IN (
 SELECT value FROM json_each(?) UNION ALL
 SELECT path FROM `+table+` WHERE ? AND vid=? AND path>=? AND path<?)`, vid, jsonText(ancestors), subtree, vid, p+"/", p+"0")
		}
	})
}

// Use one bounded query per page. A fresh manual measurement takes priority.
// Only use a shared total for restricted viewers if the index accounted for
// their List restrictions. The browsing preference to hide dots is separate.
func (s *Server) cachedFolderSizes(uid string, v volume, paths []string) map[string]cachedSize {
	out := make(map[string]cachedSize)
	if len(paths) == 0 {
		return out
	}
	scope := v.sizeVisibility()
	var boundaries map[string]bool
	for _, rule := range v.restricted {
		if rule.Rights&List == 0 {
			if boundaries == nil {
				boundaries = sizeBoundaries(v.rules)
			}
			if !boundaries[rule.Path] {
				return out
			}
		}
	}
	policy := boundaryKey(boundaries)
	rows, err := s.db.Query(`WITH requested AS (SELECT value AS path FROM json_each(?))
 SELECT path,stamp,parts,measured,0,0,0,NULL FROM indexed_sizes WHERE vid=? AND path IN requested AND (?='' OR policy=?)
 UNION ALL SELECT path,stamp,'',measured,bytes,files,folders,signature FROM folder_sizes
 WHERE vid=? AND path IN requested AND uid=? AND visibility=?`, jsonText(paths), v.ID, policy, policy, v.ID, uid, scope)
	check(err)
	defer rows.Close()
	for rows.Next() {
		var path, parts string
		var result cachedSize
		check(rows.Scan(&path, &result.stamp, &parts, &result.Measured, &result.Bytes, &result.Files, &result.Folders, &result.signature))
		if !v.permits(path, List) {
			continue
		}
		if parts != "" {
			if out[path].signature != nil {
				continue
			}
			var totals sizeParts
			check(json.Unmarshal([]byte(parts), &totals))
			result.sizeCounts = totals.visible(v)
		}
		out[path] = result
	}
	check(rows.Err())
	return out
}

type cachedSize struct {
	sizeSummary
	stamp     string
	signature []byte
}

func (s *Server) annotateFolderSizes(uid string, v volume, items []item) {
	var paths []string
	for _, it := range items {
		if it.Dir {
			paths = append(paths, it.Path)
		}
	}
	if len(paths) == 0 {
		return
	}
	totals := s.cachedFolderSizes(uid, v, paths)
	for i := range items {
		it := &items[i]
		if m, ok := totals[it.Path]; ok && it.Dir && it.stamp == m.stamp {
			it.FolderSize = &m.Bytes
		}
	}
}

// Directory iteration order is unspecified. Combine independent metadata
// hashes so a changed descendant is detectable without reading file contents.
type treeSignature [sha256.Size]byte

func (sig *treeSignature) add(entry treeSignature) {
	for i, b := range entry {
		sig[i] ^= b
	}
}

func entrySignature(p, version string) treeSignature {
	return sha256.Sum256([]byte(p + "\x00" + version))
}

func (s *Server) folderSize(w http.ResponseWriter, r *http.Request, u user) {
	q := r.URL.Query()
	v := s.access(u, q.Get("volume"), List)
	p := q.Get("path")
	st := v.inspect(p, false)
	if !st.IsDir() {
		respond(w, st.Size())
		return
	}
	version := stamp(st)
	cached := s.cachedFolderSizes(u.ID, v, []string{p})[p]
	summary := cached.sizeSummary
	if cached.stamp != version || q.Has("refresh") {
		summary = s.measureFolder(r.Context(), v, folderSizeKey{v.ID, p, u.ID}, version, cached)
	}
	if q.Has("details") {
		respond(w, summary)
	} else {
		respond(w, summary.Bytes)
	}
}

func (s *Server) measureFolder(ctx context.Context, v volume, key folderSizeKey, version string, previous cachedSize) sizeSummary {
	var summary sizeSummary
	c := &s.sizes
	c.Lock()
	if c.pending == nil {
		c.pending = make(map[folderSizeKey]*sizeSummary)
	}
	c.pending[key] = &summary
	c.Unlock()
	defer func() {
		c.Lock()
		if c.pending[key] == &summary {
			delete(c.pending, key)
		}
		c.Unlock()
	}()

	var sig treeSignature
	v.walk(ctx, key.path, true, func(name string, f fs.FileInfo) {
		sig.add(entrySignature(name, stamp(f)))
		if f.IsDir() {
			summary.Folders++
		} else {
			summary.Files++
			summary.Bytes += f.Size()
		}
	})
	summary.Measured = now()
	c.Lock()
	defer c.Unlock()
	if c.pending[key] == &summary {
		if previous.stamp != "" && (previous.sizeCounts != summary.sizeCounts || previous.signature != nil && !bytes.Equal(previous.signature, sig[:])) {
			s.dropFolderSizes(v.ID, key.path, false)
			s.refreshIndex(v.ID)
		}
		run(s.db, `INSERT OR REPLACE INTO folder_sizes(vid,path,uid,visibility,stamp,signature,bytes,files,folders,measured)
 VALUES(?,?,?,?,?,?,?,?,?,?)`, v.ID, key.path, key.uid, v.sizeVisibility(), version, sig[:], summary.Bytes, summary.Files, summary.Folders, summary.Measured)
	}
	return summary
}
