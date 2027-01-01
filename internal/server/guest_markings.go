package server

import (
	"net/http"
	"path"
	"strings"
)

// Only copy the review fields back to the guest's relative-path listing.
// Never expose the paired item's drive path, embedded keywords or file IDs.
func publicMarks(info *fileMarks) *fileMarks {
	if info == nil {
		return nil
	}
	marks := *info
	marks.Pair, marks.Embedded = nil, nil
	return &marks
}

func (s *Server) guestFileDetails(r *http.Request, g guestTarget, page []item) {
	if g.link.permissions&guestDelete != 0 {
		for i, it := range page {
			p := path.Join(g.root, it.Path)
			if g.drive.permits(p, Delete) {
				s.markDAVLock(&page[i], g.drive, p)
			}
		}
	}
	if g.link.permissions&guestReview == 0 {
		return
	}
	files := make([]item, len(page))
	for i, it := range page {
		files[i] = it
		files[i].Path = path.Join(g.root, it.Path)
	}
	s.loadMarkings(r.Context(), g.drive, g.link.owner.ID, files, false)
	for i, it := range files {
		page[i].Photo = publicMarks(it.Photo)
		page[i].Marks = publicMarks(it.Marks)
	}
}

func (s *Server) editGuestMarkings(w http.ResponseWriter, r *http.Request) {
	var in markingPatch
	decode(r, &in)
	in.validate()
	// Resolve the link and permissions after receiving the entire request, in
	// the same critical section as owner edits, moves and link revocation.
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.withGuest(w, r, guestRead|guestReview, func(g guestTarget) {
		rel := r.URL.Query().Get("path")
		require(g.info.IsDir() && rel != "", 400, "Select a file in the shared folder")
		v := folderScope(g.drive, g.root, g.info)
		defer v.Root.Close()
		st := v.inspect(rel, false)
		require(!st.IsDir(), 400, "Select files only")
		require(in.Flag == nil || mediaType(rel) == "image", 400, "Only photos can be flagged")
		files := []item{liveItem(path.Join(g.root, rel), st)}
		s.saveMarkings(r.Context(), g.drive, g.link.owner.ID, files, in)
		info := files[0].markings()
		marks := publicMarks(info)
		changed := map[string]*fileMarks{rel: marks}
		if pair := info.Pair; pair != nil {
			changed[strings.TrimPrefix(pair.Path, g.root+"/")] = marks
		}
		respond(w, changed)
	})
}
