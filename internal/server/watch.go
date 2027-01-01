package server

import (
	"errors"
	"io/fs"
	"net/http"
)

// The folder stamp detects creates, unlinks and renames from outside the
// server. Probe only the displayed children for in-place modifications.
func (s *Server) watchFolder(w http.ResponseWriter, r *http.Request, u user) {
	var req struct {
		Volume, Path, Revision string
		WatchSizes             bool
		Visible                []struct {
			Path           string
			Size, Modified int64
			Dir            bool
			WebDAVLocked   *bool
			FolderSize     *int64
		}
	}
	decode(r, &req)
	require(len(req.Visible) <= 128, 400, "Too many visible items")
	v := s.access(u, req.Volume, List)
	dir := v.inspect(req.Path, false)
	require(dir.IsDir(), 400, "Choose a folder")
	changed := req.Revision != digest(stamp(dir))
	var measured []item
	var expected []*int64
	for _, it := range req.Visible {
		if changed {
			break
		}
		valid(it.Path)
		require(it.Path != "" && parent(it.Path) == req.Path, 400, "Select direct children only")
		if !v.permits(it.Path, List) {
			changed = true
			break
		}
		st, e := v.Root.Lstat(it.Path)
		if errors.Is(e, fs.ErrNotExist) {
			changed = true
			break
		}
		check(e)
		changed = st.IsDir() != it.Dir || !st.IsDir() && !st.Mode().IsRegular() || st.Size() != it.Size || st.ModTime().UnixMilli() != it.Modified
		if !changed && !it.Dir && it.WebDAVLocked != nil {
			changed = *it.WebDAVLocked != s.davLocked(v, it.Path, false)
		}
		if it.Dir && (req.WatchSizes || it.FolderSize != nil) {
			measured = append(measured, item{Dir: true, Path: it.Path, stamp: stamp(st)})
			expected = append(expected, it.FolderSize)
		}
	}
	if !changed && len(measured) != 0 {
		s.annotateFolderSizes(u.ID, v, measured)
		for i, it := range measured {
			if (it.FolderSize == nil) != (expected[i] == nil) || it.FolderSize != nil && *it.FolderSize != *expected[i] {
				changed = true
				break
			}
		}
	}
	respond(w, object{"changed": changed})
}
