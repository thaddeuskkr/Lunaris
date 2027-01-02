package server

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"iter"
	"mime"
	"net/http"
	"os"
	"path"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

const stage = ".lunaris"

func safeName(n string) bool {
	return n != "" && n != "." && n != ".." && len(n) <= 255 &&
		utf8.ValidString(n) && !strings.ContainsAny(n, "/\\\x00\r\n") &&
		(n[0] != '.' || !strings.HasPrefix(strings.ToLower(n), stage))
}

// Return the original prefix for each component without rebuilding
// progressively longer paths. The caller validates names before use.
func pathComponents(p string) iter.Seq2[string, string] {
	return func(yield func(string, string) bool) {
		end := -1
		for name := range strings.SplitSeq(p, "/") {
			end += len(name) + 1
			if !yield(p[:end], name) {
				return
			}
		}
	}
}

// Check the original selection even if a parent was already emitted.
func selectedParent(selected map[string]bool, p string) bool {
	for prefix := range pathComponents(parent(p)) {
		if _, ok := selected[prefix]; ok && prefix != "" {
			return true
		}
	}
	return false
}

func valid(p string) {
	require(len(p) <= 4096, 400, "Path too long")
	if p == "" {
		return
	}
	for part := range strings.SplitSeq(p, "/") {
		require(safeName(part), 400, "Invalid path")
	}
}
func parent(p string) string {
	d := path.Dir(p)
	if d == "." {
		return ""
	}
	return d
}
func dot(p string) string {
	if p == "" {
		return "."
	}
	return p
}

// Reject aliases as well as escapes. os.Root independently confines every syscall.
func (v volume) inspect(p string, missing bool) fs.FileInfo {
	valid(p)
	require(v.permits(p, v.required), 403, "Folder permission denied")
	var st fs.FileInfo
	for prefix := range pathComponents(dot(p)) {
		info, e := v.Root.Lstat(prefix)
		if missing && errors.Is(e, fs.ErrNotExist) {
			return nil
		}
		check(e)
		require(info.IsDir() || info.Mode().IsRegular(), 403, "Links and special files are unavailable")
		st = info
	}
	return st
}
func (v volume) walk(ctx context.Context, p string, recursive bool, fn func(string, fs.FileInfo)) {
	v.walkExcept(ctx, p, recursive, nil, fn)
}

func (v volume) walkExcept(ctx context.Context, p string, recursive bool, skip map[string]bool, fn func(string, fs.FileInfo)) {
	f := checked(v.Root.Open(dot(p)))
	defer f.Close()
	for {
		check(ctx.Err())
		entries, err := f.ReadDir(256)
		for _, de := range entries {
			if !safeName(de.Name()) || de.Type()&fs.ModeSymlink != 0 {
				continue
			}
			name := path.Join(p, de.Name())
			if skip[name] || !v.permits(name, v.required) {
				continue
			}
			st, e := v.Root.Lstat(name)
			if errors.Is(e, fs.ErrNotExist) {
				continue
			}
			check(e)
			if !st.IsDir() && !st.Mode().IsRegular() {
				continue
			}
			fn(name, st)
			if recursive && st.IsDir() {
				v.walkExcept(ctx, name, true, skip, fn)
			}
		}
		if err == io.EOF {
			break
		}
		check(err)
	}
}
func (v volume) size(ctx context.Context, p string) int64 {
	return v.sizeExcept(ctx, p, nil)
}

func (v volume) sizeExcept(ctx context.Context, p string, skip map[string]bool) int64 {
	st := v.inspect(p, false)
	if !st.IsDir() {
		return st.Size()
	}
	var n int64
	v.walkExcept(ctx, p, true, skip, func(_ string, st fs.FileInfo) {
		if !st.IsDir() {
			n += st.Size()
		}
	})
	return n
}

// Check only direct children of folders on the sidebar page. A folder that
// disappears or cannot be opened should not prevent listing its siblings.
func (v volume) hasSubfolders(ctx context.Context, p string) bool {
	f, err := v.Root.Open(p)
	if err != nil {
		return false
	}
	defer f.Close()
	for {
		check(ctx.Err())
		entries, err := f.ReadDir(128)
		for _, entry := range entries {
			if entry.IsDir() && safeName(entry.Name()) && v.permits(path.Join(p, entry.Name()), List) {
				return true
			}
		}
		if err != nil {
			return false
		}
	}
}

type item struct {
	WebDAVLockExpires int64      `json:",omitempty"`
	WebDAVLocked      bool       `json:",omitempty"`
	Marks             *fileMarks `json:",omitempty"`
	Photo             *fileMarks `json:",omitempty"`
	Captured          string     `json:",omitempty"`
	stamp             string
	folded            string // Local sort key, omitted from the wire format and cursor.
	Favourite         bool   `json:",omitempty"`
	ID, Path, Name    string
	Rights            int    `json:",omitempty"`
	Duplicate         string `json:",omitempty"`
	Version           string `json:",omitempty"`
	Dir               bool
	Size, Modified    int64
	FolderSize        *int64 `json:",omitempty"`
	HasSubfolders     bool   `json:",omitempty"`
}

const pageSize = 200

func decodeCursor(raw string) (after item) {
	if raw != "" {
		b, err := base64.RawURLEncoding.DecodeString(raw)
		require(err == nil && json.Unmarshal(b, &after) == nil, 400, "Invalid cursor")
	}
	return after
}

func encodeCursor(last item) string {
	// Markings are not sort keys and can include a full paired file.
	last.Photo, last.Marks = nil, nil
	b, _ := json.Marshal(last)
	return base64.RawURLEncoding.EncodeToString(b)
}

func (s *Server) list(w http.ResponseWriter, r *http.Request, u user) {
	q := r.URL.Query()
	access := s.access(u, q.Get("volume"), List)
	v := access
	p := q.Get("path")
	dirs := q.Get("dirs") == "1"
	advanced := advancedSearch(q)
	photos := s.listingOptions(r, q, u.ID, &v, p, advanced)
	var revision string
	if !dirs && q.Get("watch") == "1" {
		revision = digest(stamp(v.inspect(p, false)))
	}
	var page []item
	var total int
	var cursor string
	if q.Get("photoSelect") != "" {
		require(!dirs, 400, "Selection requires a file listing")
		require(v.permits(p, List|Read), 403, "Read access required")
		photos.selection = listingSelection(q)
	}
	// Resolve the same totals for display and sorting. The optional hidden
	// filter changes the listing, not the caller's visibility in Details.
	if !dirs && photos.selection == nil && q.Get("sort") == "size" {
		photos.sortSizes = func(batch []item) { s.annotateFolderSizes(u.ID, access, batch) }
	}
	indexed := !dirs && (advanced || q.Get("q") != "") && s.indexAvailable(v.ID)
	if indexed && q.Get("cursor") == "" {
		valid(p)
		indexed = s.probeIndex(v, p)
	}
	if !dirs && (advanced || indexed) {
		page, total, cursor = s.indexedPage(r, v, p, photos)
	} else {
		page, total, cursor = v.listPage(r, p, strings.ToLower(q.Get("q")), dirs, photos)
		if !dirs && q.Get("q") == "" && s.indexAvailable(v.ID) {
			s.checkListedEntries(v.ID, page)
		}
	}
	if !dirs && photos.selection != nil && photos.selection.options != nil {
		respond(w, photos.selection.options)
		return
	}
	if !dirs && !photos.scan() {
		s.loadMarkings(r.Context(), v, u.ID, page, false)
	}
	if q.Get("versions") == "1" {
		require(v.Rights&Read != 0, 403, "Read access required")
		for i, it := range page {
			require(v.permits(it.Path, Read), 403, "Read access required")
			st := v.inspect(it.Path, false)
			require(st.IsDir() == it.Dir && st.Size() == it.Size && st.ModTime().UnixMilli() == it.Modified, 409, "Listing changed, refresh and try again")
			page[i].Version = digest(linkIdentity(st))
		}
	}
	folderID := s.listingIDs(r.Context(), v, u.ID, p, page, dirs)
	if !dirs && photos.selection == nil {
		if photos.sortSizes == nil {
			s.annotateFolderSizes(u.ID, access, page)
		}
		s.media.disk.prioritize(v.ID, page)
	}
	respond(w, object{"items": page, "cursor": cursor, "total": total, "folderID": folderID, "revision": revision, "rights": v.rightsAt(p)})
}

// Public listings reuse bounded sorting and cursors without allocating volume file IDs.
func (v volume) listPage(r *http.Request, p, search string, dirs bool, photos *photoQuery) ([]item, int, string) {
	require(v.inspect(p, false).IsDir(), 400, "Select a folder")
	// Match immediate children only, including names beyond the first page.
	prefix := strings.ToLower(r.URL.Query().Get("prefix"))
	return v.selectPage(r, dirs, photos, func(visit func(item)) {
		v.walk(r.Context(), p, search != "" || (photos.filtered() && !photos.folder), func(name string, st fs.FileInfo) {
			if dirs && !st.IsDir() {
				return
			}
			var folded string
			if (dirs && prefix != "") || search != "" {
				folded = strings.ToLower(st.Name())
				if (dirs && !strings.HasPrefix(folded, prefix)) || !strings.Contains(folded, search) {
					return
				}
			}
			if !st.IsDir() && photos != nil && photos.extensions != nil && !photos.extensions[strings.ToLower(path.Ext(name))] {
				return
			}
			it := liveItem(name, st)
			it.folded = folded
			visit(it)
		})
	})
}

// Many size and date comparisons never need the name tie-breaker.
func (it *item) sortName() string {
	if it.folded == "" {
		it.folded = strings.ToLower(it.Name)
	}
	return it.folded
}

// Compare an incoming name without allocating a lowercase copy for every
// discarded ASCII entry. Retained entries and Unicode use the cached key.
func compareNames(a, b *item) int {
	for i := range min(len(a.Name), len(b.Name)) {
		x, y := a.Name[i], b.Name[i]
		if x|y >= utf8.RuneSelf {
			return strings.Compare(a.sortName(), b.sortName())
		}
		if 'A' <= x && x <= 'Z' {
			x += 'a' - 'A'
		}
		if 'A' <= y && y <= 'Z' {
			y += 'a' - 'A'
		}
		if x != y {
			return int(x) - int(y)
		}
	}
	return len(a.Name) - len(b.Name)
}

// Compare in place so sorting batches neither copies every item into
// the comparator nor loses a lazily computed name between comparisons.
type pageSorter struct {
	items   []item
	compare func(*item, *item) int
}

func (p *pageSorter) Len() int           { return len(p.items) }
func (p *pageSorter) Swap(i, j int)      { p.items[i], p.items[j] = p.items[j], p.items[i] }
func (p *pageSorter) Less(i, j int) bool { return p.compare(&p.items[i], &p.items[j]) < 0 }

func (p *pageSorter) trim() {
	sort.Sort(p)
	p.items = p.items[:min(pageSize, len(p.items))]
}

func (v volume) selectPage(r *http.Request, dirs bool, photos *photoQuery, walk func(func(item))) ([]item, int, string) {
	q := r.URL.Query()

	order, desc := q.Get("sort"), q.Get("desc") == "1"
	sortByName := order == "" || order == "name"
	sortFolders := photos != nil && photos.sortSizes != nil
	compare := func(a, b *item) int {
		if a.Dir != b.Dir {
			if a.Dir {
				return -1
			}
			return 1
		}
		if a.Duplicate != b.Duplicate {
			if desc {
				return cmp.Compare(b.Duplicate, a.Duplicate)
			}
			return cmp.Compare(a.Duplicate, b.Duplicate)
		}
		var c int
		switch order {
		case "captured":
			if (a.Captured == "") != (b.Captured == "") {
				if a.Captured == "" {
					return 1
				}
				return -1
			}
			c = cmp.Compare(a.Captured, b.Captured)
		case "modified":
			c = cmp.Compare(a.Modified, b.Modified)
		case "size":
			if a.Dir && sortFolders {
				// Pending totals follow all known sizes in either direction.
				if (a.FolderSize == nil) != (b.FolderSize == nil) {
					if a.FolderSize == nil {
						return 1
					}
					return -1
				}
				if a.FolderSize != nil {
					c = cmp.Compare(*a.FolderSize, *b.FolderSize)
				}
			} else {
				c = cmp.Compare(a.Size, b.Size)
			}
		case "type":
			c = cmp.Compare(path.Ext(a.Name), path.Ext(b.Name))
		}
		if c == 0 {
			if a.folded != "" && b.folded != "" {
				c = strings.Compare(a.folded, b.folded)
			} else {
				c = compareNames(a, b)
			}
		}
		if c == 0 {
			c = cmp.Compare(a.Path, b.Path)
		}
		if desc {
			return -c
		}
		return c
	}
	after := decodeCursor(q.Get("cursor"))
	best := pageSorter{items: make([]item, 0, 2*pageSize), compare: compare}
	count, total := 0, 0
	// Keep the folder's cursor and ordering while filling a playback queue.
	audioOnly := !dirs && q.Get("audioOnly") == "1"
	accept := func(it item) {
		if audioOnly && (it.Dir || mediaType(it.Name) != "audio") {
			return
		}
		total++
		if after.Path != "" && compare(&it, &after) <= 0 {
			return
		}
		count++
		if len(best.items) >= pageSize && compare(&best.items[pageSize-1], &it) <= 0 {
			return
		}
		if sortByName {
			it.sortName()
		}
		best.items = append(best.items, it)
		if len(best.items) == pageSize || len(best.items) == cap(best.items) {
			best.trim()
		}
	}
	scanPhotos := photos.scan()
	if scanPhotos || sortFolders {
		// Resolve sort keys and filters before cursor comparison and trimming.
		// Batch folder lookups without retaining the whole listing.
		var batch []item
		flush := func() {
			if scanPhotos {
				photos.loadMarks(batch)
			}
			if sortFolders {
				photos.sortSizes(batch)
			}
			for _, it := range batch {
				if !scanPhotos || photos.matches(it) && (photos.selection == nil || photos.selection.include(it)) {
					accept(it)
				}
			}
			batch = batch[:0]
		}
		walk(func(it item) {
			if !scanPhotos && !it.Dir {
				accept(it)
				return
			}
			if batch == nil {
				batch = make([]item, 0, 512)
			}
			batch = append(batch, it)
			if len(batch) == cap(batch) {
				flush()
			}
		})
		flush()
	} else {
		walk(accept)
	}
	if len(best.items) != pageSize {
		best.trim()
	}
	page := best.items
	cursor := ""
	if count > pageSize {
		cursor = encodeCursor(page[pageSize-1])
	}
	if dirs {
		for i := range page {
			page[i].HasSubfolders = v.hasSubfolders(r.Context(), page[i].Path)
		}
	}
	return page, total, cursor
}

// Most pages already have persistent IDs. Fetch the whole bounded page,
// including photo partners, without taking a SQLite write lock on every visit.
func (s *Server) listingIDs(ctx context.Context, v volume, uid, folder string, page []item, dirs bool) string {
	paths := make([]string, 0, len(page)+1)
	if dirs {
		folder = ""
	}
	if folder != "" {
		paths = append(paths, folder)
	}
	for i := range page {
		it := &page[i]
		it.Rights = v.rightsAt(it.Path)
		s.markDAVLock(it, v, it.Path)
		paths = append(paths, it.Path)
		if it.Photo != nil && it.Photo.Pair != nil {
			paths = append(paths, it.Photo.Pair.Path)
		}
	}
	if len(paths) == 0 {
		return ""
	}
	ids := make(map[string]string, len(paths))
	stars := make(map[string]bool)
	var p, id string
	var star bool
	for row := range s.queryContext(ctx, `SELECT f.path,f.id,a.fid IS NOT NULL
 FROM files f LEFT JOIN favourites a ON a.uid=? AND a.fid=f.id
 WHERE f.vid=? AND f.path IN (SELECT value FROM json_each(?))`, uid, v.ID, jsonText(paths)) {
		check(row.Scan(&p, &id, &star))
		ids[p] = id
		if star {
			stars[id] = true
		}
	}
	if first := slices.IndexFunc(paths, func(p string) bool { return ids[p] == "" }); first >= 0 {
		check(ctx.Err())
		s.tx(func(t *sql.Tx) {
			// Reuse the compiled insert across the cold part of this page.
			insert := checked(t.Prepare(insertFileID))
			defer insert.Close()
			for _, path := range paths[first:] {
				if ids[path] == "" {
					id := token()
					res := checked(insert.Exec(id, v.ID, path))
					ids[path] = assignedID(t, res, id, v.ID, path)
				}
			}
		})
	}
	for i := range page {
		it := &page[i]
		it.ID = ids[it.Path]
		it.Favourite = !dirs && stars[it.ID]
		if it.Photo != nil && it.Photo.Pair != nil {
			pair := it.Photo.Pair
			pair.ID = ids[pair.Path]
		}
	}
	return ids[folder]
}

const insertFileID = "INSERT OR IGNORE INTO files(id,vid,path) VALUES(?,?,?)"

func fileID(t *sql.Tx, vid, p string) string {
	id := token()
	return assignedID(t, run(t, insertFileID, id, vid, p), id, vid, p)
}

// Another request may have created this ID since the listing read it.
func assignedID(t *sql.Tx, res sql.Result, id, vid, p string) string {
	if n, _ := res.RowsAffected(); n == 0 {
		check(t.QueryRow("SELECT id FROM files WHERE vid=? AND path=?", vid, p).Scan(&id))
	}
	return id
}

func (s *Server) fileRoutes() {
	s.storageRoute("GET /api/v1/files/{id}/lock", func(w http.ResponseWriter, r *http.Request, u user) {
		v, p, st := s.linkedItem(u, r.PathValue("id"), List|Read)
		require(st.Mode().IsRegular(), 400, "Select a file")
		respond(w, object{"expires": s.davLockExpiry(v, p)})
	})
	s.storageRoute("POST /api/v1/files/changes", s.watchFolder)
	s.compressors = make(chan struct{}, 2)
	s.storageRoute("GET /api/v1/files/{id}/entries", s.inspectArchive)
	s.storageRoute("POST /api/v1/files/{id}/extract", s.inspectArchive)
	s.storageRoute("POST /api/v1/undo/{id}", s.undoOperation)
	s.storageRoute("POST /api/v1/rename", s.batchRename)
	s.storageRoute("GET /api/v1/usage", s.usage)
	s.storageRoute("GET /api/v1/files", s.list)
	s.storageRoute("GET /api/v1/files/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		var vid, p string
		check(s.db.QueryRow("SELECT vid,path FROM files WHERE id=?", r.PathValue("id")).Scan(&vid, &p))
		v := s.access(u, vid, Read)
		st := v.inspect(p, false)
		require(!st.IsDir(), 400, "Use archive for folders")
		f, e := v.Root.Open(p)
		check(e)
		defer f.Close()
		// Bind the range validator to the file we actually opened. A
		// replacement between inspection and open must not extend an old prefix.
		opened, e := f.Stat()
		check(e)
		require(opened.Mode().IsRegular() && os.SameFile(st, opened), 409, "File changed before download")
		serve(w, r, p, opened, f, r.URL.Query().Has("preview"))
		if r.Method == "GET" && !r.URL.Query().Has("preview") {
			s.auditFile(v, u.ID, "download", p, "")
		}
	})
	s.storageRoute("GET /api/v1/size", s.folderSize)
	s.storageRoute("POST /api/v1/files", s.mutate)
	s.storageRoute("POST /api/v1/files/plan", s.planFiles)
	s.storageRoute("POST /api/v1/archives", func(w http.ResponseWriter, r *http.Request, u user) {
		op := readOp(r)
		archiveType(op.Format)
		v := s.access(u, op.Volume, Read|List)
		for _, p := range op.Paths {
			v.inspect(p, false)
		}
		encoded := jsonText(op)
		id := token()
		run(s.db, "INSERT INTO archives VALUES(?,?,?,?)", id, u.ID, encoded, now()+120)
		respond(w, object{"id": id})
	})
	s.storageRoute("GET /api/v1/archives/{id}", func(w http.ResponseWriter, r *http.Request, u user) {
		var raw string
		check(s.db.QueryRow("SELECT spec FROM archives WHERE id=? AND uid=? AND expires>?", r.PathValue("id"), u.ID, now()).Scan(&raw))
		var op operation
		check(json.Unmarshal([]byte(raw), &op))
		s.archive(w, r, u, op)
	})
	s.storageRoute("POST /api/v1/archive", func(w http.ResponseWriter, r *http.Request, u user) { s.archive(w, r, u, readOp(r)) })
}

var previewTypes = map[string]string{
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".png":  "image/png",
	".gif":  "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".mp4":  "video/mp4",
	".mov":  "video/quicktime",
	".webm": "video/webm",
	".ogg":  "audio/ogg",
	".mp3":  "audio/mpeg",
	".wav":  "audio/wav",
	".flac": "audio/flac",
	".m4a":  "audio/mp4",
	".m4v":  "video/mp4",
	".opus": "audio/ogg",
}

func serve(w http.ResponseWriter, r *http.Request, p string, st fs.FileInfo, f io.ReadSeeker, preview bool) {
	kind := "attachment"
	typ := "application/octet-stream"
	if preview {
		ext := strings.ToLower(path.Ext(p))
		typ = previewTypes[ext]
		if typ == "" {
			typ = "text/plain; charset=utf-8"
		}
		kind = "inline"
	}
	name := path.Base(p)
	disposition := mime.FormatMediaType(kind, map[string]string{"filename": name})
	if r.Pattern == namedPublicDownload && strings.HasPrefix(disposition, "attachment; filename*=") {
		// Keep filename* for standards-aware clients. Some downloaders (including
		// curl -OJ) only read filename and otherwise save the percent-escaped URL.
		disposition += "; filename=" + strconv.Quote(name)
	}
	h := w.Header()
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Content-Disposition", disposition)
	h.Set("Content-Type", typ)
	h.Set("ETag", `"`+digest(stamp(st))+`"`)
	http.ServeContent(w, r, name, st.ModTime(), f)
}

type operation struct {
	restore                      string   // server-authorized Undo destination only
	NewFolder                    bool     `json:"newFolder,omitempty"`
	Proof                        string   `json:"proof,omitempty"`
	Decisions                    []string `json:"decisions,omitempty"`
	Volume, Op, To, Name, Format string
	ToVolume                     string
	Paths                        []string
}

func readOp(r *http.Request) operation {
	var op operation
	decode(r, &op)
	validateOp(op)
	return op
}
func validateOp(op operation) {
	valid(op.To)
	require(len(op.Paths) > 0 && len(op.Paths) <= 5000, 400, "Select 1–5000 items")
	for _, p := range op.Paths {
		valid(p)
		require(p != "", 400, "Select an item")
	}
}
func (s *Server) mutate(w http.ResponseWriter, r *http.Request, u user) {
	op := readOp(r)
	rights, cross := operationRights(op)
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.access(u, op.Volume, rights)
	defer s.refreshIndex(v.ID)
	target := v
	if cross {
		target = s.access(u, op.ToVolume, Write)
		defer s.refreshIndex(target.ID)
	}
	var undo []reversal
	var choices map[int]string
	var conflicts map[int]fileConflict
	if op.Proof != "" || len(op.Decisions) > 0 {
		plan := s.mutationPlan(r.Context(), u, v, target, op)
		choices, conflicts = plan.resolve(op)
	}
	if op.NewFolder {
		require(len(choices) == 0, 409, "Resolve duplicate names before grouping")
		s.createDestination(r.Context(), v, op, u.ID)
		defer func() {
			if len(undo) == 0 {
				_ = v.Root.Remove(op.To)
			}
		}()
	}
	skipped := 0
	actual := ""
	replaced := false
	// On failure the preceding paths finished. The failing path may itself be partially changed.
	for i, p := range op.Paths {
		if len(op.Paths) > 1 {
			w.Header().Set("X-Lunaris-Failed-Index", strconv.Itoa(i))
		}
		dest := destinationFor(op, p)
		switch choices[i] {
		case "skip":
			skipped++
			continue
		case "keep":
			dest = nextFreeName(target, dest)
		}
		actual = dest
		var replace string
		if choices[i] == "replace" {
			replace = conflicts[i].identity
			replaced = true
		}
		trash := s.applySelection(r.Context(), u, v, target, op.Op, p, dest, replace)
		moved := op.Op == "move" || op.Op == "rename"
		step := selectionUndo(v, target, p, dest, moved, trash)
		// An empty move step disables Undo for the entire selection.
		if moved || step.Trash != "" {
			undo = append(undo, step)
		}
	}
	if !replaced {
		s.saveUndo(w, u, undo)
	}
	w.Header().Del("X-Lunaris-Failed-Index")
	if op.Proof != "" {
		if len(op.Paths) > 1 {
			actual = ""
		}
		respond(w, object{"target": actual, "skipped": skipped, "completed": len(op.Paths) - skipped})
		return
	}
	respond(w, true)
}

// Interactive and queued selections use the same publication and Undo
// rules. A replacement carries the identity from the confirmed conflict.
func (s *Server) applySelection(ctx context.Context, u user, from, to volume, op, src, dst, replace string) string {
	switch {
	case replace != "":
		s.replaceItem(ctx, u, from, to, src, dst, replace, op == "move")
	case from.ID != to.ID:
		s.crossDrive(ctx, u, from, to, src, dst, op == "move")
	default:
		return s.mutateOne(ctx, u, from, op, src, dst, false)
	}
	return ""
}

// Workers may have refreshed both volumes during publication.
func selectionUndo(from, to volume, src, dst string, moved bool, trash string) reversal {
	if moved {
		return movedItem(from, to, src, dst)
	}
	if trash != "" && from.permits(src, List|Read|Write) {
		return reversal{Source: from.ID, Destination: from.ID, Before: src, Trash: trash}
	}
	return reversal{}
}

// Create the destination only after checking the entire selection. A
// concurrent creator must never turn a new folder request into a merge.
func (s *Server) createDestination(ctx context.Context, v volume, op operation, actor string) {
	require(v.inspect(parent(op.To), false).IsDir() && v.inspect(op.To, true) == nil, 409, "Choose an unused folder name")
	seen := make(map[string]bool, len(op.Paths))
	sources := make(map[string]bool, len(op.Paths))
	folder := foldPath(op.To)
	for _, p := range op.Paths {
		check(ctx.Err())
		dest := destinationFor(op, p)
		valid(dest)
		require(v.permits(dest, Write|Move), 403, "Destination permission denied")
		key := foldPath(dest)
		require(!seen[key], 409, "Two selected items have the same name")
		seen[key] = true
		source := foldPath(p)
		sources[source] = true
		require(!withinPath(source, folder), 400, "Cannot move a folder into itself")
		st := v.inspect(p, false)
		if st.IsDir() {
			v.checkTree(ctx, p, v.required, true)
			v.checkTree(ctx, dest, Write, false)
		}
		v.checkMove(p, dest)
	}
	for p := range sources {
		require(!selectedParent(sources, p), 400, "Select the parent folder only")
	}
	s.guardPaths(ctx, v, op.To)
	check(v.Root.Mkdir(op.To, 0750))
	s.emitEvent(v, actor, "mkdir", op.To, "")
}

// The HTTP API and mounted protocols share name checks, ID tracking, quota
// enforcement and deletion semantics. The caller holds rootsMu and mu and
// checks the operation's rights. SFTP Rmdir permits only empty directories.
func (s *Server) mutateOne(ctx context.Context, u user, v volume, op, p, dest string, emptyOnly bool) string {
	valid(p)
	require(p != "", 400, "Select an item")
	if op == "delete" {
		dest = ""
	}
	s.guardPaths(ctx, v, p, dest)
	if op == "mkdir" || op == "create" {
		require(v.inspect(p, true) == nil, 409, "Already exists")
		if op == "mkdir" {
			check(v.Root.MkdirAll(p, 0750))
		} else {
			if v.rules.MaxFiles > 0 || v.rules.Free > 0 {
				v.rules.HourBytes, v.rules.HourFiles = 0, 0
				s.admitGrowth(ctx, u, v, 0, "")
			}
			f := checked(v.Root.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0640))
			s.addedFile(v.ID, u.ID, 0)
			check(f.Close())
		}
		s.emitEvent(v, u.ID, op, p, "")
		return ""
	}
	src := v.inspect(p, false)
	if src.IsDir() {
		v.checkSourceTree(ctx, p)
	}
	if op == "delete" {
		return s.deleteItem(ctx, v, p, u.ID, src, emptyOnly)
	}
	require(op == "move" || op == "copy" || op == "rename", 400, "Invalid action")
	valid(dest)
	require(dest != "", 400, "Choose a destination")
	require(!containsDir(p, dest), 400, "Choose a different folder")
	require(v.inspect(dest, true) == nil, 409, "Destination exists")
	if src.IsDir() {
		v.checkTree(ctx, dest, Write, false)
	}
	if op == "copy" {
		s.transferTree(ctx, u, v, v, p, dest, src, false, nil)
		return ""
	}
	s.guardDAV(v, p, src.IsDir())
	v.checkMove(p, dest)
	fileWork(ctx).beginPublish(ctx)
	s.moveEntry(v, p, dest, nil)
	s.emitEvent(v, u.ID, op, p, dest)
	return ""
}

func (s *Server) moveEntry(v volume, p, dest string, replace *replacement) {
	if replace != nil {
		defer s.invalidateUsage(v.ID)
	}
	s.tx(func(t *sql.Tx) {
		publishEntry(t, v, p, dest, replace)
		moveMetadata(t, v.ID, p, dest)
	})
}

// Bind the drive as ?1 and the original path as ?2. With SQLite's binary
// ordering, descendants start at "name/" and end before "name0". Bound
// the index scan first, then exclude siblings such as "name.txt".
const fileTree = `vid=?1 AND path>=?2 AND path<?2||'0' AND (path=?2 OR path>=?2||'/')`
const completedTree = `vid=?1 AND state='done' AND target>=?2 AND target<?2||'0' AND (target=?2 OR target>=?2||'/')`

func deleteFileTree(t *sql.Tx, vid, p string) {
	run(t, "DELETE FROM files WHERE "+fileTree, vid, p)
}

func moveMetadata(t *sql.Tx, vid, p, dest string) {
	deleteFileTree(t, vid, dest)
	run(t, "UPDATE files SET path=?3||substr(path,length(?2)+1) WHERE "+fileTree, vid, p, dest)
	run(t, "UPDATE uploads SET target=?3||substr(target,length(?2)+1) WHERE "+completedTree, vid, p, dest)
}
