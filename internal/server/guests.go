package server

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
	"time"
)

// These bits are local to public links. They never grant workspace access.
const (
	guestRead = 1 << iota
	guestGet
	guestWrite
	guestDelete
	guestReview
)

func guestPermissions(v volume, folder bool) int {
	if v.Rights&(List|Read|Share) != List|Read|Share {
		return 0
	}
	rights := guestRead | guestGet
	if folder {
		rights |= guestReview
	}
	if folder && v.Rights&Write != 0 {
		rights |= guestWrite
	}
	if v.Rights&Delete != 0 {
		rights |= guestDelete
	}
	return rights
}
func guestPreviewable(p string) bool {
	if mediaType(p) == "image" {
		return true
	}
	ext := strings.ToLower(path.Ext(p))
	switch ext {
	case ".txt", ".md", ".log", ".ts", ".js", ".jsx", ".tsx", ".yaml", ".yml", ".go", ".py", ".rs", ".rb", ".csv", ".json", ".sql", ".sh", ".css", ".html", ".xml", ".toml", ".ini", ".conf", ".env":
		return true
	}
	return previewTypes[ext] != ""
}

func checkPermissions(v volume, p string, folder bool, rights int) {
	require(rights > 0 && rights & ^(guestRead|guestGet|guestWrite|guestDelete|guestReview) == 0, 400, "Select at least one valid permission")
	require(rights&guestReview == 0 || (folder && rights&guestRead != 0), 400, "Review requires Browse and preview on a folder")
	require(folder || rights&guestWrite == 0, 400, "Uploads require a folder")
	require(rights&^guestPermissions(v, folder) == 0, 403, "You cannot grant these permissions")
	require(folder || rights&guestRead == 0 || rights&guestGet != 0 || guestPreviewable(p), 400, "This file cannot be previewed. Select Download to share its contents.")
}

type guestTarget struct {
	link  publicShare
	drive volume
	root  string
	info  fs.FileInfo
}

// Caller holds rootsMu. Reopen the creator's storage and intersect the grant
// with current rights, including when the visitor is signed in as an admin.
func (s *Server) withGuest(w http.ResponseWriter, r *http.Request, need int, fn func(guestTarget)) {
	s.openPublic(w, r, need, fn, func(link publicShare) {
		s.visit(w, r, link, func(out http.ResponseWriter) { s.serveSelection(out, r, link, need) })
	})
}

func (s *Server) openPublic(w http.ResponseWriter, r *http.Request, need int, fn func(guestTarget), selection func(publicShare)) {
	link := s.lookupShare(r)
	if link.hash != "" {
		key := cookieValue(r, "unlocked")
		if key == "" || !s.exists("SELECT 1 FROM share_sessions WHERE id=? AND share=? AND expires>?", digest(key), link.id, now()) {
			require(need == 0, 403, "Password required")
			respond(w, object{"locked": true})
			return
		}
	}
	s.withPublicTarget(link, need, fn, selection)
}

// The caller has checked the password, or is filtering saved names without
// returning protected metadata. Always recheck the owner's live permissions.
func (s *Server) withPublicTarget(link publicShare, need int, fn func(guestTarget), selection func(publicShare)) {
	link.owner.home = s.openHome(link.owner.ID)
	if link.owner.home != nil {
		defer link.owner.home.Root.Close()
	}
	if strings.HasPrefix(link.identity, "set:") {
		selection(link)
		return
	}
	v, p, st := s.linkedItem(link.owner, link.fid, List|Read|Share)
	require(linkIdentity(st) == link.identity, 404, "Link unavailable")
	link.permissions &= guestPermissions(v, st.IsDir())
	v.required = List | Read | Share
	if need&guestWrite != 0 {
		v.required |= Write
	}
	if need&guestDelete != 0 {
		v.required |= Delete
	}
	require(v.permits(p, v.required), 403, "Permission denied")
	require(link.permissions != 0 && link.permissions&need == need, 403, "Permission denied")
	fn(guestTarget{link, v, p, st})
}

const publicBase = "/api/v1/public/{token}"
const namedPublicDownload = "GET " + publicBase + "/download/{file...}"

// Both download routes must use the same selection, bandwidth and activity rules.
func publicAction(r *http.Request) string {
	if r.Pattern == namedPublicDownload {
		return "/download"
	}
	return strings.TrimPrefix(r.Pattern, "GET "+publicBase)
}

func publicFilePath(r *http.Request) string {
	name := r.PathValue("file")
	require(name != "" && !r.URL.Query().Has("path"), 400, "Specify one file in the download URL")
	valid(name)
	return name
}

func (s *Server) guestRoutes() {
	route := func(pattern string, need int, fn func(http.ResponseWriter, *http.Request, guestTarget)) {
		s.entryRoute(pattern, func(w http.ResponseWriter, r *http.Request) {
			s.rootsMu.RLock()
			defer s.rootsMu.RUnlock()
			if r.Method == "DELETE" {
				s.mu.Lock()
				defer s.mu.Unlock()
			}
			s.withGuest(w, r, need, func(g guestTarget) { s.visit(w, r, g.link, func(out http.ResponseWriter) { fn(out, r, g) }) })
		})
	}
	s.sharedReadRoutes(publicBase, route)
	route("GET "+publicBase+"/lock", guestRead|guestDelete, func(w http.ResponseWriter, r *http.Request, g guestTarget) {
		g.target(r.URL.Query().Get("path"), func(v volume, p string, st fs.FileInfo) {
			require(st.Mode().IsRegular(), 400, "Select a file")
			respond(w, object{"expires": s.davLockExpiry(v, p)})
		})
	})
	route(namedPublicDownload, guestGet, func(w http.ResponseWriter, r *http.Request, g guestTarget) {
		rel := publicFilePath(r)
		if !g.info.IsDir() {
			// A client may use the URL extension even when it ignores Content-Disposition.
			require(rel == path.Base(g.root), 404, "Shared file unavailable")
			rel = ""
		}
		g.target(rel, func(v volume, p string, st fs.FileInfo) {
			serveSharedFile(w, r, v, p, st, p, false)
		})
	})
	s.entryRoute("PUT "+publicBase+"/markings", s.editGuestMarkings)
	route("DELETE "+publicBase+"/file", guestDelete, s.guestDeleteFile)
	route("PUT "+publicBase+"/file", guestWrite, s.guestUpload)
}

func (s *Server) sharedReadRoutes(base string, route func(string, int, func(http.ResponseWriter, *http.Request, guestTarget))) {
	route("GET "+base, 0, func(w http.ResponseWriter, r *http.Request, g guestTarget) {
		metadata := object{"name": path.Base(g.root), "folder": g.info.IsDir(), "permissions": g.link.permissions, "expires": g.link.expires}
		if g.link.direct != 0 {
			metadata["rights"] = g.link.direct
			if g.info.IsDir() && g.link.direct&directView != 0 {
				metadata["hiddenLocked"] = g.drive.HiddenLocked
				if d := g.drive.Browsing; d != nil {
					// Apply drive filters on the server without disclosing the
					// sender's filter text to recipients of a single folder.
					// Show the inherited filter indicator only for fields that the
					// viewer has not replaced or explicitly cleared.
					p := s.browsingPreferences(g.link.recipient)
					filtered := d.Flag != "" && p.Flag == nil || d.Colour != "" && p.Colour == nil ||
						d.Tag != "" && p.Tag == nil || d.Extensions != "" && p.Extensions == nil
					metadata["browsing"] = struct {
						displayDefaults
						Sort          string
						Desc, HideRaw bool
						Filtered      bool `json:"filtered"`
					}{d.displayDefaults, d.Sort, d.Desc, d.HideRaw, filtered}
				}
			}
		}
		if !g.info.IsDir() {
			metadata["size"] = g.info.Size()
			if g.link.permissions&guestDelete != 0 {
				if expires := s.davLockExpiry(g.drive, g.root); expires != 0 {
					metadata["webdavLocked"] = true
					metadata["webdavLockExpires"] = expires
				}
			}
			if token := r.PathValue("token"); token != "" && !strings.HasPrefix(token, "saved-") && g.link.permissions&guestGet != 0 {
				metadata["downloadUrl"] = publicDownloadURL(r, token, g.root)
			}
		}
		respond(w, metadata)
	})
	route("GET "+base+"/files", guestRead, func(w http.ResponseWriter, r *http.Request, g guestTarget) {
		require(g.info.IsDir(), 400, "Select a folder")
		v := folderScope(g.drive, g.root, g.info)
		defer v.Root.Close()
		p := r.URL.Query().Get("path")
		if st := v.inspect(p, false); !st.IsDir() {
			files := []item{liveItem(p, st)}
			s.guestFileDetails(r, g, files)
			respond(w, object{"item": files[0]})
			return
		}
		page, total, cursor := v.listPage(r, p, "", false, nil)
		s.guestFileDetails(r, g, page)
		respond(w, object{"items": page, "total": total, "cursor": cursor})
	})
	route("GET "+base+"/download", guestGet, func(w http.ResponseWriter, r *http.Request, g guestTarget) {
		g.target(r.URL.Query().Get("path"), func(v volume, p string, st fs.FileInfo) {
			linkedDownload(w, r, v, p, st)
		})
	})
	route("GET "+base+"/preview", guestRead, s.guestPreview)
}

// A single-file link accepts only its exact target. For folders, resolve
// every guest path inside a separate directory handle pinned to the share.
func (g guestTarget) target(rel string, fn func(volume, string, fs.FileInfo)) {
	if rel == "" {
		fn(g.drive, g.root, g.info)
		return
	}
	require(g.info.IsDir(), 400, "Invalid file link")
	v := folderScope(g.drive, g.root, g.info)
	defer v.Root.Close()
	fn(v, rel, v.inspect(rel, false))
}

func (s *Server) guestPreview(w http.ResponseWriter, r *http.Request, g guestTarget) {
	rel := r.URL.Query().Get("path")
	g.target(rel, func(v volume, p string, st fs.FileInfo) {
		s.guestPreviewFile(w, r, v, p, st, p, g.link)
	})
}

// Every public route (including flat selections) must use the same
// representation. Range and HEAD apply to the derivative, never its source.
func (s *Server) guestPreviewFile(w http.ResponseWriter, r *http.Request, v volume, p string, st fs.FileInfo, name string, link publicShare) {
	// PDF.js needs the complete original, including any private annotations.
	if link.permissions&guestGet != 0 && strings.EqualFold(path.Ext(name), ".pdf") {
		serveSharedFile(w, r, v, p, st, name, false)
		return
	}
	if mediaType(name) != "image" || (link.permissions&guestGet != 0 && strings.HasPrefix(previewTypes[strings.ToLower(path.Ext(name))], "image/")) {
		serveSharedFile(w, r, v, p, st, name, true)
		return
	}
	require(st.Mode().IsRegular(), 415, "Choose a photo")
	f, err := v.Root.Open(p)
	check(err)
	defer f.Close()
	identity := mediaIdentity(st)
	verify := func() {
		opened, err := f.Stat()
		check(err)
		require(mediaIdentity(opened) == identity, 404, "File changed")
	}
	verify()
	key := digest("guest-image-v2:" + v.ID + "\x00" + identity + ":" + path.Ext(name) + ":" + fmt.Sprint(link.permissions&guestGet) + ":" + link.watermark)
	in := s.media.photoInput(f, name, st, v.ID, v.Root, p)
	data := s.media.loadPreview(r.Context(), key, nil, &in, func() []byte {
		var img []byte
		if link.permissions&guestGet == 0 {
			img = s.protectedImage(r.Context(), in, decodeWatermark(link.watermark))
		} else {
			img = s.media.thumbnail(r.Context(), in, viewerSide)
		}
		verify()
		return img
	})
	verify()
	require(len(data) > 0, 415, "Image preview unavailable")
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Content-Disposition", "inline")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("ETag", `"`+key+`"`)
	http.ServeContent(w, r, "", st.ModTime(), bytes.NewReader(data))
}

func serveSharedFile(w http.ResponseWriter, r *http.Request, v volume, p string, st fs.FileInfo, name string, preview bool) {
	require(!st.IsDir(), 400, "Choose a file")
	file, err := v.Root.Open(p)
	check(err)
	defer file.Close()
	opened, err := file.Stat()
	check(err)
	require(linkIdentity(opened) == linkIdentity(st), 404, "File changed")
	var content io.ReadSeeker = file
	if preview {
		require(guestPreviewable(name), 415, "Preview unavailable for this file type")
		if previewTypes[strings.ToLower(path.Ext(name))] == "" {
			content = io.NewSectionReader(file, 0, min(opened.Size(), 262144))
		}
	}
	serve(w, r, name, opened, content, preview)
}

func (s *Server) guestDeleteFile(w http.ResponseWriter, r *http.Request, g guestTarget) {
	rel := r.URL.Query().Get("path")
	g.target(rel, func(v volume, p string, st fs.FileInfo) {
		require(!st.IsDir(), 400, "Only individual files can be deleted")
		target := path.Join(g.root, rel)
		require(os.SameFile(st, g.drive.inspect(target, false)), 409, "Shared file changed")
		s.deleteItem(r.Context(), g.drive, target, "", st, true)
		s.refreshIndex(g.drive.ID)
	})
	respond(w, true)
}

// Blind uploads always target the shared folder. Only browsers with Read
// can select a subdirectory. Never accept an absolute drive path or policy.
func (g guestTarget) destination(r *http.Request) string {
	q := r.URL.Query()
	dir, name := q.Get("path"), q.Get("name")
	require(g.info.IsDir() && safeName(name), 400, "Choose a valid filename")
	require(dir == "" || g.link.permissions&guestRead != 0, 403, "Cannot select a subfolder")
	valid(dir)
	folder := path.Join(g.root, dir)
	require(g.drive.inspect(folder, false).IsDir(), 400, "Choose a folder")
	target := path.Join(folder, name)
	valid(target)
	require(g.drive.permits(target, g.drive.required|Write), 403, "Folder permission denied")
	return target
}

// Reserve before reading the request body, then reauthorize before publishing.
// Staged guest data cannot be resumed or accessed through the user's queue.
func (s *Server) guestUpload(w http.ResponseWriter, r *http.Request, g guestTarget) {
	_, doneReading := s.sharedUploadBody(w, r, g)
	defer doneReading()
	size := r.ContentLength
	require(size >= 0 && size <= 8<<40, 400, "Provide a file size up to 8 TiB")
	j := job{ID: token(), UID: g.link.owner.ID, Volume: g.drive.ID, Size: size, Policy: "guest"}
	v := g.drive
	target := g.destination(r)
	func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.admitUpload(r.Context(), g.link.owner, v, size, "")
		run(s.db, `INSERT INTO uploads(id,uid,vid,path,size,mtime,chunk,hashes,key,policy,ttl,state,created)
   VALUES(?,?,?,?,?,0,1048576,'','','guest',0,'guest',?)`, j.ID, j.UID, j.Volume, target, size, now())
	}()
	f, err := v.Root.OpenFile(j.part(), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	defer s.cleanupTransient(v.Root, j, err == nil)
	check(err)
	defer f.Close()
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(2 * time.Hour))
	defer http.NewResponseController(w).SetReadDeadline(time.Time{})
	n, err := io.Copy(f, io.LimitReader(r.Body, size+1))
	require(err == nil && n == size, 400, "Incomplete upload")
	check(f.Sync())
	st, err := f.Stat()
	check(err)
	check(f.Close())
	s.mu.Lock()
	defer s.mu.Unlock()
	s.withSharedUpload(w, r, func(g guestTarget) {
		require(g.drive.ID == v.ID && g.destination(r) == target, 409, "Shared folder moved. Retry the upload.")
		s.admitUpload(r.Context(), g.link.owner, g.drive, size, j.ID)
		s.publishGuest(g.drive, j, g.drive.organized(target, now()), st, "guest")
		recordVisit(s.db, g.link.id, 0, 0, 1)
	})
	respond(w, true)
}

func (s *Server) publishGuest(v volume, j job, target string, st fs.FileInfo, prior string) {
	// Atomic link creation never overwrites. Return the same response on
	// collisions so an upload-only visitor does not learn existing names.
	v.inspect(target, true)
	j.checkStage(v, st, false)
	s.guardPaths(context.Background(), v, target)
	check(v.Root.MkdirAll(path.Dir(target), 0750))
	dst := target
	for i := 1; ; i++ {
		valid(dst)
		s.guardPaths(context.Background(), v, dst)
		require(v.permits(dst, v.required|Write), 403, "Folder permission denied")
		run(s.db, "UPDATE uploads SET state='publishing',target=?,stamp=? WHERE id=?", dst, stamp(st), j.ID)
		err := v.Root.Link(j.part(), dst)
		if err == nil {
			break
		}
		run(s.db, "UPDATE uploads SET state=? WHERE id=?", prior, j.ID)
		if !errors.Is(err, fs.ErrExist) {
			check(err)
		}
		ext := path.Ext(target)
		dst = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(target, ext), i, ext)
	}
	s.addedFile(v.ID, j.UID, j.Size)
	removePart(v, j)
	if dir, err := v.Root.Open(path.Dir(dst)); err == nil {
		_ = dir.Sync()
		dir.Close()
	}
	s.complete(v, j)
}
