package server

import (
	"context"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
)

// Only a folder grant includes adjacent RAW/JPEG partners. A file grant or
// flat selection must never read or change markings on an unshared sibling.
type shareMarkAccess struct {
	pairs    bool
	write    int
	metadata bool
}

type shareBrowser struct {
	guestTarget
	members map[string]shareMember
	uid     string
}

func (s *Server) shareBrowserRoutes() {
	for _, base := range []string{"/api/v1/direct-shares/{id}", publicBase} {
		s.storageRoute("GET "+base+"/browser/{action}", s.browseShare)
		s.storageRoute("PUT "+base+"/browser/markings", s.markShare)
		s.storageRoute("PUT "+base+"/browser/favourites", s.saveSharedItems("favourites"))
		s.storageRoute("POST "+base+"/browser/recent", s.saveSharedItems("recent"))
		s.storageRoute("POST "+base+"/browser/collections", s.saveSharedItems("collection"))
		s.storageRoute("GET "+base+"/browser/archive", s.downloadSharedSelection)
	}
}

func (s *Server) withShareBrowser(w http.ResponseWriter, r *http.Request, u user, fn func(shareBrowser)) {
	open := func(g guestTarget, members map[string]shareMember) {
		access := &shareMarkAccess{pairs: g.info != nil && g.info.IsDir(), metadata: g.link.permissions&guestGet != 0}
		uid := u.ID
		if g.link.direct&directEdit != 0 {
			access.write = Write | Delete
		}
		if g.link.permissions&guestReview != 0 {
			uid = g.link.owner.ID
			access.write = Write
		}
		g.drive.markAccess = access
		fn(shareBrowser{g, members, uid})
	}
	if id := r.PathValue("id"); id != "" {
		s.withDirect(id, u, directView, func(g guestTarget) { open(g, nil) })
		return
	}
	s.openPublic(w, r, guestRead, func(g guestTarget) { open(g, nil) }, func(link publicShare) {
		b := s.sharedSelection(link)
		open(b.guestTarget, b.members)
	})
}

func (s *Server) sharedSelection(link publicShare) shareBrowser {
	require(link.permissions&guestRead != 0, 403, "Permission denied")
	v, files := s.selectionFiles(link)
	members := make(map[string]shareMember, len(files))
	for _, f := range files {
		members[f.alias] = f
	}
	return shareBrowser{guestTarget: guestTarget{link: link, drive: v}, members: members}
}

// Resolve only a share-relative name or an exact flat alias. Keep drive IDs
// and original paths entirely on the server, including for media requests.
func (b shareBrowser) resolve(rel string) (string, fs.FileInfo) {
	if b.members != nil {
		f, ok := b.members[rel]
		require(ok, 404, "Shared file unavailable")
		return f.p, f.inspect(b.drive)
	}
	_, p, st := b.directPath(rel, 0)
	return p, st
}

func (b shareBrowser) relative(p string) string {
	if p == b.root {
		return ""
	}
	return strings.TrimPrefix(p, b.root+"/")
}

func (b shareBrowser) rights(p string) int {
	if b.link.direct != 0 {
		return b.link.direct & allowedDirect(b.drive.rightsAt(p))
	}
	v := b.drive
	v.Rights = v.rightsAt(p)
	return b.link.permissions & guestPermissions(v, true)
}

func (b shareBrowser) canChangeFile(rights int) bool {
	if b.link.direct != 0 {
		return rights&(directEdit|directDelete|directMove) != 0
	}
	return rights&guestDelete != 0
}

// A browser download streams straight to the save destination. Pin the
// shared folder before inspecting members so ZIP names are share-relative.
func (s *Server) downloadSharedSelection(w http.ResponseWriter, r *http.Request, u user) {
	s.withShareBrowser(w, r, u, func(b shareBrowser) {
		require(b.link.permissions&guestGet != 0, 403, "Download permission required")
		names := r.URL.Query()["path"]
		require(len(names) > 0 && len(names) <= 500, 400, "Select 1–500 items")
		if b.link.direct == 0 && r.Method != http.MethodHead {
			d := s.limits(b.link.owner.ID).down.admin.download(w, r)
			defer d.down.streams.Add(-1)
			w = d
		}
		if b.members != nil {
			selected := make([]shareMember, 0, len(names))
			for _, name := range names {
				f, ok := b.members[name]
				require(ok, 404, "Shared file unavailable")
				delete(b.members, name)
				selected = append(selected, f)
			}
			selectionZIP(w, r, b.drive, selected)
		} else {
			require(b.info.IsDir(), 400, "Choose a shared folder")
			v := folderScope(b.drive, b.root, b.info)
			defer v.Root.Close()
			for _, name := range names {
				require(name != "", 400, "Select a folder item")
				valid(name)
				v.inspect(name, false)
			}
			streamArchive(w, r, v, names, s.archiveFilename("zip"), "")
		}
		if b.link.direct == 0 && r.Method != http.MethodHead && r.Context().Err() == nil {
			recordVisit(s.db, b.link.id, 0, 1, 0)
		}
	})
}

func (s *Server) browseShare(w http.ResponseWriter, r *http.Request, u user) {
	s.withShareBrowser(w, r, u, func(b shareBrowser) {
		q := r.URL.Query()
		rel, action := q.Get("path"), r.PathValue("action")
		if action == "locate" {
			s.locateSharedItem(w, b, u.ID, q.Get("id"))
			return
		}
		if action == "list" {
			s.shareListing(w, r, b, rel, u.ID)
			return
		}
		if action == "description" {
			require(b.link.direct&directView != 0 && b.info.IsDir(), 403, "Choose a shared folder")
			v := folderScope(b.drive, b.root, b.info)
			defer v.Root.Close()
			folderDescription(w, v, rel, func(it *item) {
				it.Rights = b.rights(path.Join(b.root, it.Path))
			})
			return
		}
		p, st := b.resolve(rel)
		v := b.drive
		if action == "size" {
			require(st.IsDir(), 400, "Choose a folder")
			var files, folders, total int64
			v.walk(r.Context(), p, true, func(_ string, st fs.FileInfo) {
				if st.IsDir() {
					folders++
				} else {
					files++
					total += st.Size()
				}
			})
			respond(w, object{"files": files, "folders": folders, "bytes": total})
			return
		}
		require(!st.IsDir(), 400, "Select a file")
		if action == "lock" {
			require(b.canChangeFile(b.rights(p)), 403, "Permission denied")
			respond(w, object{"expires": s.davLockExpiry(v, p)})
			return
		}
		// A preview-only link must use the exact same limited or watermarked
		// representation as a guest. Never expose source metadata or derivatives.
		require(b.link.permissions&guestGet != 0, 403, "Download permission required")
		switch action {
		case "text":
			require(textName(p), 415, "Choose a text file")
			limit := int64(textLimit)
			if q.Get("preview") == "1" {
				limit = 256 << 10
			}
			data := textWindow(v, p, st, limit)
			require(validText(data), 415, "This file is not UTF-8 text.")
			editable := b.link.direct != 0 && b.rights(p)&directEdit != 0 && st.Size() <= limit
			var expires int64
			if editable {
				expires = s.davLockExpiry(v, p)
			}
			respond(w, object{"revision": textVersion(v, p, st, data), "text": string(data), "size": st.Size(), "truncated": st.Size() > limit, "editable": editable && expires == 0, "webdavLocked": expires != 0, "webdavLockExpires": expires, "warning": "Saving changes the original for everyone."})
		case "playlist":
			aliases := make(map[string]string, len(b.members))
			for alias, f := range b.members {
				aliases[f.p] = alias
			}
			tracks, skipped := readPlaylist(r, v, p, st, func(track string) string {
				if b.members != nil {
					return aliases[track]
				}
				if !b.info.IsDir() || !strings.HasPrefix(track, b.root+"/") {
					return ""
				}
				return b.relative(track)
			})
			respond(w, object{"tracks": tracks, "skipped": skipped})
		case "entries":
			defer s.reserveCompressor("Archive processing is busy. Retry shortly.")()
			ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
			defer cancel()
			f, e := v.Root.Open(p)
			check(e)
			defer f.Close()
			opened, e := f.Stat()
			check(e)
			require(linkIdentity(opened) == linkIdentity(st), 409, "Archive changed.")
			entries := scanArchive(ctx, f, p, st.Size(), nil, nil)
			respond(w, object{"entries": entries, "writable": false})
		case "thumbnail", "histogram", "metadata", "stream", "waveform":
			uid := u.ID
			if b.link.direct == 0 {
				uid = b.link.owner.ID
			}
			d := s.limits(uid).down.admin.download(w, r)
			defer d.down.streams.Add(-1)
			s.serveMediaFile(d, r, v, p, st, action)
		default:
			fail(404, "Unknown action")
		}
	})
}

func (s *Server) shareListing(w http.ResponseWriter, r *http.Request, b shareBrowser, rel, viewer string) {
	q := r.URL.Query()
	selection := listingSelection(q)
	search := strings.ToLower(strings.TrimSpace(q.Get("q")))
	v := b.drive
	var page []item
	var cursor string
	var total int
	folder := false
	scopedMarks := false
	rights := b.rights(b.root)
	if b.members != nil && rel == "" {
		folder = true
		// Keep the normal batch, filter and cursor logic. Only the lookup
		// uses real paths. Names and paths are both aliases on a flat link.
		photos := &photoQuery{selection: selection, loadMarks: func(batch []item) {
			for i, it := range batch {
				batch[i].Path = b.members[it.Path].p
			}
			s.loadMarkings(r.Context(), v, b.uid, batch, false)
			for i := range batch {
				batch[i].Path = batch[i].Name
			}
		}}
		page, total, cursor = v.selectPage(r, false, photos, func(visit func(item)) {
			for name, f := range b.members {
				if strings.Contains(strings.ToLower(name), search) {
					visit(f.item(v))
				}
			}
		})
	} else {
		p, st := b.resolve(rel)
		rights = b.rights(p)
		folder = st.IsDir()
		if folder {
			scoped := folderScope(v, b.root, b.info)
			defer scoped.Root.Close()
			var photos *photoQuery
			if b.link.direct != 0 {
				require(q.Get("dirs") != "1", 400, "Choose a file listing")
				photos = s.listingOptions(r, q, viewer, &scoped, rel, false)
			} else {
				// Public links allow selection but do not inherit personal filters.
				photos = s.photoQuery(r.Context(), nil, b.uid, scoped, rel)
			}
			photos.selection = selection
			scopedMarks = true
			page, total, cursor = scoped.listPage(r, rel, search, false, photos)
			if !photos.scan() {
				photos.loadMarks(page)
			}
		} else {
			require(selection == nil, 400, "Selection requires a folder")
			it := liveItem(p, st)
			it.Path = rel
			if b.members != nil {
				it.Name = rel
			}
			page = []item{it}
			total = 1
		}
	}
	if selection != nil && selection.options != nil {
		respond(w, selection.options)
		return
	}
	files := make([]item, len(page))
	for i, it := range page {
		files[i] = it
		if b.members != nil {
			files[i].Path = b.members[it.Path].p
		} else {
			files[i].Path = path.Join(b.root, it.Path)
		}
	}
	favourite := s.shareStars(b, viewer, files, page, rel)
	if !scopedMarks && selection == nil {
		s.loadMarkings(r.Context(), v, b.uid, files, false)
	}
	for i, it := range files {
		out := &page[i]
		out.Rights = b.rights(it.Path)
		if b.canChangeFile(out.Rights) {
			s.markDAVLock(out, v, it.Path)
		}
		out.Photo, out.Marks = it.Photo, it.Marks
		if b.link.permissions&guestGet != 0 {
			out.Captured = it.Captured
		}
		if out.Photo != nil {
			if b.link.permissions&guestGet == 0 {
				out.Photo.Embedded = nil
			}
			if pair := out.Photo.Pair; pair != nil {
				if !scopedMarks {
					pair.Path = b.relative(pair.Path)
				}
				pair.Rights = b.rights(path.Join(b.root, pair.Path))
			}
		}
	}
	respond(w, object{"items": page, "total": total, "cursor": cursor, "folder": folder, "favourite": favourite, "rights": rights, "review": b.link.permissions&guestReview != 0})
}

func (s *Server) markShare(w http.ResponseWriter, r *http.Request, u user) {
	var in struct {
		Paths  []string
		Review bool
		markingPatch
	}
	decode(r, &in)
	in.validate()
	require(len(in.Paths) > 0 && len(in.Paths) <= 500, 400, "Select 1–500 files")
	s.mu.Lock()
	defer s.mu.Unlock()
	s.withShareBrowser(w, r, u, func(b shareBrowser) {
		require(in.Review == (b.link.permissions&guestReview != 0), 409, "Review access changed. Refresh before editing.")
		files := make([]item, len(in.Paths))
		seen := map[string]bool{}
		for i, rel := range in.Paths {
			p, st := b.resolve(rel)
			require(!st.IsDir() && !seen[p], 400, "Select distinct files")
			require(in.Flag == nil || mediaType(p) == "image", 400, "Only photos can be flagged")
			seen[p] = true
			files[i] = liveItem(p, st)
		}
		s.saveMarkings(r.Context(), b.drive, b.uid, files, in.markingPatch)
		changes := map[string]*fileMarks{}
		for i, it := range files {
			info := it.markings()
			marks := publicMarks(info)
			changes[in.Paths[i]] = marks
			if info.Pair != nil {
				changes[b.relative(info.Pair.Path)] = marks
			}
		}
		respond(w, changes)
	})
}
