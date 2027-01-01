package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

type fileMarks struct {
	Flag, Colour               string
	Tags, Embedded             []string `json:",omitempty"`
	Pair                       *item    `json:",omitempty"`
	SharedFlags, SharedTags    bool
	CanFlag, CanColour, CanTag bool
}

// Keep Photo exclusive to images for clients that use it to enable photo review.
func (it item) markings() *fileMarks {
	if it.Photo != nil {
		return it.Photo
	}
	return it.Marks
}

const rawExtensions = ".dng .nef .cr2 .cr3 .arw .raf .rw2 .orf .pef .srw .raw .nrw .rwl .3fr .iiq .x3f .erf .dcr .kdc"

// Only fixed extension names from the server go into this partial index.
const stemExpression = "substr(location,1,length(location)-length(ext))"

var rawSuffixes = stringSet(strings.Fields(rawExtensions))
var pairableFiles = "dir=0 AND lower(ext) IN ('.jpeg','.jpg','" + strings.ReplaceAll(rawExtensions, " ", "','") + "')"

func isRaw(name string) bool {
	return rawSuffixes[strings.ToLower(path.Ext(name))]
}

func (s *Server) photoIndex() {
	run(s.db, "CREATE INDEX IF NOT EXISTS index_by_photo_stem ON file_index(vid,"+stemExpression+") WHERE "+pairableFiles)
	// Request one metadata-only pass for photos indexed by older builds.
	if !s.exists("SELECT 1 FROM settings WHERE key='photo_tags'") {
		s.tx(func(t *sql.Tx) {
			run(t, "UPDATE file_index SET metadata='' WHERE metadata<>'' AND ("+pairableFiles+" OR (dir=0 AND lower(ext) IN ('.tif','.tiff','.heic','.heif')))")
			run(t, "INSERT INTO settings VALUES('photo_tags','1')")
		})
	}
}

func photoStem(n string) string {
	ext := path.Ext(n)
	if len(n) == len(ext) || !(strings.EqualFold(ext, ".jpg") || strings.EqualFold(ext, ".jpeg") || rawSuffixes[strings.ToLower(ext)]) {
		return ""
	}
	return foldPath(n[:len(n)-len(ext)])
}

func liveItem(p string, st fs.FileInfo) item {
	it := item{Path: p, Name: path.Base(p), Dir: st.IsDir(), Size: st.Size(), Modified: st.ModTime().UnixMilli()}
	if it.Dir || mediaType(it.Name) != "" {
		it.stamp = stamp(st)
	}
	return it
}

// A pinned folder uses relative names for all filesystem work. Only the
// index and marking tables use the path from the original drive root.
func (v volume) indexPath(p string) string {
	if v.prefix == "" {
		return p
	}
	if p == "" {
		return v.prefix
	}
	return v.prefix + "/" + p
}

func (v volume) relativeIndexPath(p string) (string, bool) {
	if v.prefix == "" || p == v.prefix {
		return strings.TrimPrefix(p, v.prefix), true
	}
	return strings.CutPrefix(p, v.prefix+"/")
}

// Only pair unambiguous, accessible siblings. Read names once per directory
// per batch, even for a new shoot the background index hasn't reached yet.
func (s *Server) pairPhotos(ctx context.Context, v volume, items []item) {
	type candidates struct {
		jpeg, raw string
		ambiguous bool
	}
	dirs := map[string]map[string]*candidates{}
	for i := range items {
		it := &items[i]
		if it.Photo == nil {
			continue
		}
		stem := photoStem(it.Name)
		if stem == "" {
			continue
		}
		dir := parent(it.Path)
		if dirs[dir] == nil {
			dirs[dir] = map[string]*candidates{}
		}
		dirs[dir][stem] = &candidates{}
	}
	if len(dirs) == 0 {
		return
	}
	consider := func(p string) {
		c := dirs[parent(p)][photoStem(path.Base(p))]
		if c == nil || c.ambiguous || len(p) > 4096 || !v.permits(p, v.required|List|Read) {
			return
		}
		slot := &c.jpeg
		if isRaw(p) {
			slot = &c.raw
		}
		if *slot != "" {
			c.ambiguous = true
		}
		*slot = p
	}
	// Use the stem index only when the directory still matches the completed
	// inventory. A stale directory falls back to its live entries. In either
	// case the partner is statted through every component before disclosure.
	fresh := map[string]bool{}
	if s.indexAvailable(v.ID) {
		names := make([]string, 0, len(dirs))
		for dir := range dirs {
			names = append(names, v.indexPath(dir))
		}
		var stems []string
		for _, row := range s.rows(`SELECT path,stamp FROM file_index WHERE vid=? AND dir=1 AND path IN (SELECT value FROM json_each(?))
   UNION ALL SELECT '',rootstamp FROM index_status WHERE vid=?`, v.ID, jsonText(names), v.ID) {
			full := row["path"].(string)
			dir, ok := v.relativeIndexPath(full)
			if !ok || dirs[dir] == nil {
				continue
			}
			st, err := v.Root.Lstat(dot(dir))
			if err != nil || !st.IsDir() || stamp(st) != row["stamp"] {
				continue
			}
			fresh[dir] = true
			prefix := ""
			if full != "" {
				prefix = foldPath(full) + "/"
			}
			for stem := range dirs[dir] {
				stems = append(stems, prefix+stem)
			}
		}
		if len(stems) > 0 {
			for _, p := range s.textColumn("SELECT path FROM file_index WHERE vid=? AND "+pairableFiles+" AND "+stemExpression+" IN (SELECT value FROM json_each(?))", v.ID, jsonText(stems)) {
				if rel, ok := v.relativeIndexPath(p); ok && fresh[parent(rel)] {
					consider(rel)
				}
			}
		}
	}
	for dir := range dirs {
		if fresh[dir] {
			continue
		}
		f, err := v.Root.Open(dot(dir))
		if err != nil {
			continue
		}
		for {
			if ctx.Err() != nil {
				f.Close()
				check(ctx.Err())
			}
			entries, e := f.ReadDir(256)
			for _, de := range entries {
				if de.Type().IsRegular() && safeName(de.Name()) {
					consider(path.Join(dir, de.Name()))
				}
			}
			if e != nil {
				if e != io.EOF {
					delete(dirs, dir)
				}
				break
			}
		}
		f.Close()
	}
	for i := range items {
		it := &items[i]
		if it.Photo == nil {
			continue
		}
		c := dirs[parent(it.Path)][photoStem(it.Name)]
		if c == nil || c.ambiguous || c.jpeg == "" || c.raw == "" {
			continue
		}
		p := c.raw
		if it.Path == c.raw {
			p = c.jpeg
		} else if it.Path != c.jpeg {
			continue
		}
		if st, e := sharedFile(v.Root, p); e == nil && st != nil {
			other := liveItem(p, st)
			other.Rights = v.rightsAt(p)
			it.Photo.Pair = &other
		}
	}
}

// Empty scope is the collaborative set. Changing a rule switches sets,
// never promoting existing personal edits into the shared one.
func photoScope(shared bool, uid string) string {
	if shared {
		return ""
	}
	return uid
}

type photoRecord struct {
	flag, colour, captured string
	tags, embedded         []string
}

func mergeTags(a, b []string) []string {
	if len(b) == 0 {
		return a
	}
	seen := map[string]bool{}
	var out []string
	for _, src := range [][]string{a, b} {
		for _, t := range src {
			k := foldPath(t)
			if !seen[k] {
				seen[k] = true
				out = append(out, t)
			}
		}
	}
	return out
}

// Batch the lookups for both sides. The index is disposable, while edits
// belong to stable file IDs and remain usable before the first index pass.
func (s *Server) loadMarkings(ctx context.Context, v volume, uid string, items []item, dates bool) {
	paths := map[string]string{}
	for i := range items {
		it := &items[i]
		if it.Dir || !v.permits(it.Path, List|Read) {
			continue
		}
		marks := &fileMarks{SharedFlags: v.rules.SharePhotoFlags, SharedTags: v.rules.SharePhotoTags}
		if mediaType(it.Name) == "image" {
			it.Photo = marks
		} else {
			it.Marks = marks
		}
		// Only photos and capture-date sorts need indexed media metadata.
		if it.Photo != nil || dates {
			paths[v.indexPath(it.Path)] = it.stamp
		} else {
			paths[v.indexPath(it.Path)] = ""
		}
	}
	if len(paths) == 0 {
		return
	}
	if v.markAccess == nil || v.markAccess.pairs {
		s.pairPhotos(ctx, v, items)
	}
	for _, it := range items {
		if it.Photo != nil && it.Photo.Pair != nil {
			pair := it.Photo.Pair
			paths[v.indexPath(pair.Path)] = pair.stamp
		}
	}
	records := make(map[string]photoRecord, len(paths))
	var p, custom, embedded string
	var rec photoRecord
	for row := range s.queryContext(ctx, `SELECT p.key,coalesce(a.flag,''),coalesce(a.colour,''),coalesce(b.tags,'[]'),
 coalesce(json_extract(nullif(i.metadata,''),'$.captured'),''),coalesce(json_extract(nullif(i.metadata,''),'$.keywords'),'[]')
 FROM json_each(?) p
 LEFT JOIN files f ON f.vid=? AND f.path=p.key
 LEFT JOIN photo_marks a ON a.fid=f.id AND a.scope=?
 LEFT JOIN photo_marks b ON b.fid=f.id AND b.scope=?
 LEFT JOIN file_index i ON p.value<>'' AND i.vid=? AND i.path=p.key AND i.stamp=p.value AND i.suspect=0`,
		jsonText(paths), v.ID, photoScope(v.rules.SharePhotoFlags, uid), photoScope(v.rules.SharePhotoTags, uid), v.ID) {
		rec = photoRecord{}
		check(row.Scan(&p, &rec.flag, &rec.colour, &custom, &rec.captured, &embedded))
		if custom != "[]" {
			check(json.Unmarshal([]byte(custom), &rec.tags))
		}
		if embedded != "[]" {
			check(json.Unmarshal([]byte(embedded), &rec.embedded))
		}
		rel, _ := v.relativeIndexPath(p)
		records[rel] = rec
	}
	for i := range items {
		it := &items[i]
		rec := records[it.Path]
		it.Captured = rec.captured
		info := it.markings()
		if info == nil {
			continue
		}
		need := Write
		if access := v.markAccess; access != nil {
			need = access.write
		}
		writable := need != 0 && v.permits(it.Path, need)
		if pair := info.Pair; pair != nil {
			other := records[pair.Path]
			writable = writable && pair.Rights&need == need
			if it.Captured == "" {
				it.Captured = other.captured
			}
			// A pair can form after one or both photos were marked separately.
			// Prefer JPEG decisions and combine both sets of tags until the next edit.
			if isRaw(it.Name) {
				rec, other = other, rec
			}
			if rec.flag == "" {
				rec.flag = other.flag
			}
			if rec.colour == "" {
				rec.colour = other.colour
			}
			rec.tags = mergeTags(rec.tags, other.tags)
			rec.embedded = mergeTags(rec.embedded, other.embedded)
		}
		info.Colour, info.Tags = rec.colour, rec.tags
		info.CanColour, info.CanTag = !info.SharedFlags || writable, !info.SharedTags || writable
		if it.Photo != nil {
			info.Flag, info.Embedded, info.CanFlag = rec.flag, rec.embedded, info.CanColour
			// Preview-only links must not expose source tags through selection
			// counts or exact matches, even before the response is serialized.
			if v.markAccess != nil && !v.markAccess.metadata {
				it.Captured, info.Embedded = "", nil
			}
		}
	}
}

func photoIDs(t *sql.Tx, vid string, it *item) {
	if it.Photo != nil && it.Photo.Pair != nil {
		other := it.Photo.Pair
		other.ID = fileID(t, vid, other.Path)
	}
}

func validColour(c string) bool {
	return slices.Contains([]string{"", "red", "yellow", "green", "blue", "purple"}, c)
}
func validFlag(f string) bool { return f == "" || f == "pick" || f == "reject" }
func validTag(t string) bool {
	return t != "" && utf8.RuneCountInString(t) <= 80 && strings.IndexFunc(t, unicode.IsControl) < 0
}

type photoChange struct {
	Volume string
	IDs    []string
	markingPatch
}

type markingPatch struct {
	SharedFlags, SharedTags bool
	Flag, Colour            *string
	AddTags, RemoveTags     []string
}

func (s *Server) markFiles(w http.ResponseWriter, r *http.Request, u user) {
	var in photoChange
	decode(r, &in)
	require(len(in.IDs) > 0 && len(in.IDs) <= 500, 400, "Select 1–500 files")
	in.validate()
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.access(u, in.Volume, List|Read)
	files := make([]item, 0, len(in.IDs))
	for _, row := range s.rows("SELECT id,path FROM files WHERE vid=? AND id IN (SELECT value FROM json_each(?))", v.ID, jsonText(in.IDs)) {
		p := row["path"].(string)
		it := liveItem(p, v.inspect(p, false))
		require(!it.Dir, 400, "Select files only")
		require(in.Flag == nil || mediaType(p) == "image", 400, "Only photos can be flagged")
		it.ID = row["id"].(string)
		files = append(files, it)
	}
	require(len(files) == len(in.IDs), 409, "Selection changed. Refresh and try again.")
	respond(w, s.saveMarkings(r.Context(), v, u.ID, files, in.markingPatch))
}

func (in markingPatch) validate() {
	flags := in.Flag != nil || in.Colour != nil
	tags := len(in.AddTags) + len(in.RemoveTags)
	require(flags || tags > 0, 400, "Choose a flag, colour or tag")
	require(in.Flag == nil || validFlag(*in.Flag), 400, "Choose pick, reject or no flag")
	require(in.Colour == nil || validColour(*in.Colour), 400, "Choose a label colour")
	require(tags <= 64, 400, "Change up to 64 tags at a time")
	for _, list := range [][]string{in.AddTags, in.RemoveTags} {
		for i, t := range list {
			list[i] = strings.TrimSpace(t)
			require(validTag(list[i]), 400, "Use a single line of 1–80 characters per tag")
		}
	}
}

// Caller holds s.mu. Only the caller resolves targets, including guest paths.
func (s *Server) saveMarkings(ctx context.Context, v volume, uid string, files []item, in markingPatch) map[string]*fileMarks {
	flags := in.Flag != nil || in.Colour != nil
	tags := len(in.AddTags) + len(in.RemoveTags)
	require((!flags || v.rules.SharePhotoFlags == in.SharedFlags) && (tags == 0 || v.rules.SharePhotoTags == in.SharedTags), 409, "Marking visibility changed. Refresh before editing.")
	s.loadMarkings(ctx, v, uid, files, false)
	removed := map[string]bool{}
	for _, t := range in.RemoveTags {
		removed[foldPath(t)] = true
	}
	for _, it := range files {
		info := it.markings()
		require((!flags || info.CanColour) && (tags == 0 || info.CanTag), 403, "Write access required to edit shared markings")
		if in.Flag != nil {
			info.Flag = *in.Flag
		}
		if in.Colour != nil {
			info.Colour = *in.Colour
		}
		if tags > 0 {
			info.Tags = slices.DeleteFunc(info.Tags, func(t string) bool { return removed[foldPath(t)] })
			info.Tags = mergeTags(info.Tags, in.AddTags)
			require(len(info.Tags) <= 64 || len(in.AddTags) == 0, 400, "Keep up to 64 custom tags per file")
		}
	}
	changed := map[string]*fileMarks{}
	s.tx(func(tx *sql.Tx) {
		for i := range files {
			it := &files[i]
			if it.ID == "" {
				it.ID = fileID(tx, v.ID, it.Path)
			}
			if changed[it.ID] != nil {
				continue
			}
			check(ctx.Err())
			photoIDs(tx, v.ID, it)
			info := it.markings()
			for _, file := range []*item{it, info.Pair} {
				if file == nil {
					continue
				}
				if flags && it.Photo == nil {
					// A renamed photo may still have a flag. Leave it untouched.
					run(tx, `INSERT INTO photo_marks(fid,scope,colour) VALUES(?,?,?)
      ON CONFLICT(fid,scope) DO UPDATE SET colour=excluded.colour`, file.ID, photoScope(info.SharedFlags, uid), info.Colour)
				} else if flags {
					run(tx, `INSERT INTO photo_marks(fid,scope,flag,colour) VALUES(?,?,?,?)
      ON CONFLICT(fid,scope) DO UPDATE SET flag=excluded.flag,colour=excluded.colour`,
						file.ID, photoScope(info.SharedFlags, uid), info.Flag, info.Colour)
				}
				if tags > 0 {
					run(tx, `INSERT INTO photo_marks(fid,scope,tags) VALUES(?,?,?)
      ON CONFLICT(fid,scope) DO UPDATE SET tags=excluded.tags`, file.ID, photoScope(info.SharedTags, uid), jsonText(info.Tags))
				}
				result := *info
				result.Pair = nil
				changed[file.ID] = &result
			}
		}
	})
	return changed
}

type photoQuery struct {
	loadMarks         func([]item)
	flag, colour, tag string
	hideRaw, dates    bool
	folder            bool
	extensions        map[string]bool
	selection         *photoSelection
	sortSizes         func([]item)
}

func (s *Server) photoQuery(ctx context.Context, q url.Values, uid string, v volume, p string) *photoQuery {
	f := &photoQuery{flag: q.Get("flag"), colour: q.Get("colour"), tag: strings.TrimSpace(q.Get("tag")), hideRaw: q.Get("hideRaw") == "1", dates: q.Get("sort") == "captured"}
	f.loadMarks = func(items []item) { s.loadMarkings(ctx, v, uid, items, f.dates) }
	require(validColour(f.colour) && (validFlag(f.flag) || f.flag == "unflagged"), 400, "Invalid flag or colour filter")
	require(f.tag == "" || validTag(f.tag), 400, "Enter a tag of up to 80 characters")
	f.tag = foldPath(f.tag)
	if f.filtered() {
		require(v.permits(p, List|Read), 403, "Read access required")
	}
	return f
}
func (f *photoQuery) filtered() bool {
	return f != nil && (f.flag != "" || f.colour != "" || f.tag != "")
}
func (f *photoQuery) scan() bool {
	return f != nil && (f.filtered() || f.dates || f.hideRaw || f.selection != nil)
}
func (f *photoQuery) matches(it item) bool {
	if f.folder && it.Dir {
		return true
	}
	m := it.markings()
	if m == nil {
		return !f.filtered()
	}
	if f.hideRaw && m.Pair != nil && isRaw(it.Name) {
		return false
	}
	if f.colour != "" && f.colour != m.Colour {
		return false
	}
	if f.flag == "unflagged" {
		if it.Photo == nil || m.Flag != "" {
			return false
		}
	} else if f.flag != "" && f.flag != m.Flag {
		return false
	}
	return f.tag == "" || m.hasTag(f.tag, false)
}

func (m *fileMarks) hasTag(tag string, exact bool) bool {
	for _, terms := range [][]string{m.Tags, m.Embedded} {
		for _, t := range terms {
			key := foldPath(t)
			if key == tag || (!exact && strings.Contains(key, tag)) {
				return true
			}
		}
	}
	return false
}
