package server

import (
	"fmt"
	"net/http"
)

// Labels, passwords, raw URLs and private drives are outside this review.
// Show configured permissions even for a disabled drive or creator so an
// administrator can revoke a link before reinstating access.
func (s *Server) adminShareRoutes() {
	s.route("GET /api/v1/admin/shares", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		links := s.rows(`SELECT l.id,l.created,l.expires,COALESCE(a.views,0) views,COALESCE(a.downloads,0) downloads,COALESCE(a.uploads,0) uploads,COALESCE(a.last,0) lastActivity,l.password<>'' AS protected,
 f.vid,f.path,l.identity LIKE 'set:%' AS selection,l.identity LIKE 'dir:%' AS folder,
 g.rights AS permissions,u.name AS owner,v.name AS drive
 FROM shares l JOIN users u ON u.id=l.uid JOIN files f ON f.id=l.fid JOIN volumes v ON v.id=f.vid
 JOIN share_permissions g ON g.share=l.id LEFT JOIN share_activity a ON a.share=l.id
 WHERE f.vid NOT IN (SELECT vid FROM homes) AND (l.expires=0 OR l.expires>?)
 ORDER BY l.created DESC,l.id`, now())
		for _, link := range links {
			drive := link["drive"].(string)
			if link["selection"].(int64) != 0 {
				selectionDetails(link, drive, s.selection(link["id"].(string), link["vid"].(string)))
			} else {
				link["location"] = drive + " / " + link["path"].(string)
			}
			delete(link, "selection")
			delete(link, "path")
			delete(link, "vid")
			delete(link, "drive")
		}
		respond(w, links)
	})
	s.route("DELETE /api/v1/admin/shares/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		require(u.Admin, 403, "Administrator required")
		s.mu.Lock()
		defer s.mu.Unlock()
		res := run(s.db, `DELETE FROM shares WHERE id=? AND EXISTS (
 SELECT 1 FROM files WHERE files.id=shares.fid AND vid NOT IN (SELECT vid FROM homes))`, r.PathValue("id"))
		n, err := res.RowsAffected()
		check(err)
		require(n == 1, 404, "Link not found")
		s.audit(u.ID, "Revoke shared drive link", "")
		respond(w, true)
	})
}

func selectionDetails(link object, drive string, members []shareMember) {
	paths := make([]string, len(members))
	for i, m := range members {
		paths[i] = m.p
	}
	link["items"] = paths
	link["folder"] = 1
	link["location"] = fmt.Sprintf("%s / %d files", drive, len(paths))
}
