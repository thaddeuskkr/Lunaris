package server

import (
	"fmt"
	"io/fs"
	"net/http"
)

// Review only when the caller may see existing metadata. A drop-only
// destination never reveals presence and "ask" defaults to keeping both.
func (s *Server) planUploads(w http.ResponseWriter, r *http.Request, u user) {
	var in struct {
		Volume, Policy string
		Files          []struct {
			Path        string
			Size, Mtime int64
		}
	}
	decode(r, &in)
	require(len(in.Files) > 0 && len(in.Files) <= 200, 400, "Choose 1–200 uploads")
	v := s.access(u, in.Volume, Write)
	links := s.linkLocations(v.ID)
	warnings := []string{}
	conflicts := []fileConflict{}
	reviews := make([]string, len(in.Files))
	keep := make([]string, len(in.Files))
	var exposed, public, revoked bool
	at := now()
	reviewExisting := in.Policy == "ask" || replaces(in.Policy)
	for i, file := range in.Files {
		valid(file.Path)
		require(file.Path != "" && file.Size >= 0, 400, "Invalid file")
		p := v.organized(file.Path, at)
		valid(p)
		if !v.permits(p, List|Write) || !v.permits(file.Path, List|Write) {
			continue
		}
		dir := parent(p)
		exposed = exposed || links.contains(dir)
		public = public || insideFolder(links.public, dir)
		keep[i] = uploadReview(v, p, nil, links)
		reviews[i] = keep[i]
		if !reviewExisting {
			continue
		}
		revoked = revoked || links.linked[p]
		if st := v.inspect(p, true); st != nil {
			reviews[i] = uploadReview(v, p, st, links)
			if in.Policy == "ask" {
				conflicts = append(conflicts, fileConflict{Index: i, Incoming: conflictSide{Size: file.Size, Modified: file.Mtime}, Existing: sideInfo(st), Replace: !st.IsDir() && v.permits(p, Delete)})
			}
		}
	}
	if public {
		warnings = append(warnings, "This folder has a public link. Guests may see the files you upload.")
	} else if exposed {
		warnings = append(warnings, "People with access to this shared folder may see the files you upload.")
	}
	if revoked {
		warnings = append(warnings, "Replacing a shared file can revoke direct access or invalidate a public link, including a link to an entire selection.")
	}
	respond(w, object{"conflicts": conflicts, "warnings": warnings, "reviews": reviews, "keep": keep})
}

func uploadReview(v volume, p string, st fs.FileInfo, links linkLocations) string {
	identity := ""
	if st != nil {
		identity = linkIdentity(st)
	}
	dir := parent(p)
	return digest(fmt.Sprintf("%s\x00%s\x00%t\x00%t\x00%t\x00%d\x00%s", v.ID, p, links.contains(dir), insideFolder(links.public, dir), links.linked[p], v.RulesRevision, identity))
}
func (s *Server) checkReview(v volume, p, policy, review string) {
	if review == "" {
		return
	}
	require(v.permits(p, List|Write), 403, "Destination access changed")
	var st fs.FileInfo
	if replaces(policy) {
		st = v.inspect(p, true)
	}
	require(uploadReview(v, p, st, s.linkLocations(v.ID)) == review, 409, "Destination or sharing changed. Review the upload again.")
}
func (s *Server) checkUploadReview(v volume, p string, j job) {
	var review string
	if !scanOptional(s.db.QueryRow("SELECT review FROM upload_reviews WHERE id=?", j.ID), &review) {
		return
	}
	s.checkReview(v, p, j.Policy, review)
}
