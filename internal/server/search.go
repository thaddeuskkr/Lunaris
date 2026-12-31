package server

import (
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
)

func advancedSearch(q url.Values) bool {
	for _, k := range []string{"within", "exclude", "ext", "kind", "min", "max", "from", "until", "tags", "taken", "duplicates", "integrity", "match"} {
		if q.Get(k) != "" {
			return true
		}
	}
	return false
}

func (s *Server) indexAvailable(id string) bool {
	if busy, _ := s.indexBusy(id); busy {
		return false
	}
	return s.exists("SELECT 1 FROM index_status WHERE vid=? AND scanned>0 AND failed=0", id)
}

// Directory mtime changes on external creates, removals and renames. Probe
// a bounded set on the first search page. Larger trees also reconcile in
// the background without holding a watcher or an open fd per directory.
func (s *Server) probeIndex(v volume, p string) bool {
	changed := func() bool { s.refreshIndex(v.ID); return false }
	if p == "" {
		var root string
		if e := s.db.QueryRow("SELECT rootstamp FROM index_status WHERE vid=?", v.ID).Scan(&root); e != nil {
			return false
		}
		info, e := v.Root.Lstat(".")
		if e != nil || stamp(info) != root {
			return changed()
		}
	}
	for _, row := range s.rows("SELECT path,stamp FROM file_index WHERE vid=? AND dir=1 AND (?='' OR path=? OR instr(path,?||'/')=1) ORDER BY folded,path LIMIT 64", v.ID, p, p, p) {
		name := row["path"].(string)
		if !v.permits(name, List) {
			continue
		}
		info, e := visibleEntry(v.Root, name)
		if e != nil || info == nil || stamp(info) != row["stamp"] {
			return changed()
		}
	}
	return true
}

// Mirror ACL restrictions before counting, grouping duplicates or paging.
// Column aliases come only from the two fixed queries below.
func (v volume) indexScope(alias string, need int) (string, []any) {
	var condition strings.Builder
	var args []any
	if v.hide {
		condition.WriteString(" AND instr('/'||" + alias + ".path,'/.')=0")
	}
	for _, r := range v.restricted {
		if r.Rights&need == need {
			continue
		}
		condition.WriteString(" AND " + alias + ".location<>? AND instr(" + alias + ".location,?||'/')<>1")
		args = append(args, r.Path, r.Path)
	}
	return condition.String(), args
}

// Parameterize all search values including the cursor. The only expressions
// interpolated into the SQL are selected from the fixed cases below.
func (s *Server) indexedPage(r *http.Request, v volume, p string, photos *photoQuery) ([]item, int, string) {
	require(v.inspect(p, false).IsDir(), 400, "Select a folder")
	q := r.URL.Query()
	where := "i.vid=?"
	args := []any{v.ID}
	add := func(expr string, params ...any) { where += " AND " + expr; args = append(args, params...) }
	if p != "" {
		add("i.path>=? AND i.path<?", p+"/", p+"0")
	}
	for _, f := range []struct{ key, expr string }{
		{"q", "instr(i.folded,?)>0"}, {"within", "instr(i.location,?)>0"}, {"exclude", "instr(i.location,?)=0"},
	} {
		if str := q.Get(f.key); str != "" {
			if f.key == "q" {
				add(f.expr, strings.ToLower(str))
			} else {
				add(f.expr, foldPath(str))
			}
		}
	}
	if kind := q.Get("kind"); kind != "" {
		require(kind == "folder" || kind == "file", 400, "Choose files or folders")
		add("i.dir=?", kind == "folder")
	}
	if extensions := q.Get("ext"); extensions != "" {
		require(strings.Count(extensions, ",") < 50, 400, "Enter at most 50 extensions")
		start := len(args)
		for x := range strings.SplitSeq(extensions, ",") {
			x = strings.TrimPrefix(strings.TrimSpace(x), ".")
			if x == "" {
				continue
			}
			args = append(args, "."+strings.ToLower(x))
		}
		count := len(args) - start
		require(count > 0, 400, "Enter a file extension")
		add("i.dir=0 AND lower(i.ext) IN (" + strings.Repeat("?,", count-1) + "?)")
	}
	for _, f := range []struct{ key, expr string }{
		{"min", "i.dir=0 AND i.size>=?"}, {"max", "i.dir=0 AND i.size<=?"},
		{"from", "i.modified>=?"}, {"until", "i.modified<?"},
	} {
		if raw := q.Get(f.key); raw != "" {
			n, e := strconv.ParseInt(raw, 10, 64)
			require(e == nil && (n >= 0 || f.key == "from" || f.key == "until"), 400, "Invalid size or date filter")
			add(f.expr, n)
		}
	}
	duplicates := q.Get("duplicates") == "1"
	need := List
	if duplicates || q.Get("match") != "" || q.Get("tags") != "" || q.Get("integrity") == "1" || q.Get("taken") != "" {
		need |= Read
		require(v.permits(p, Read), 403, "Read access required")
		add("i.dir=0")
	}
	scope, params := v.indexScope("i", need)
	where += scope
	args = append(args, params...)
	if duplicates {
		scope, params := v.indexScope("d", need)
		add(`i.content<>'' AND i.suspect=0 AND EXISTS(SELECT 1 FROM file_index d WHERE d.vid=i.vid AND d.content<>'' AND d.content=i.content AND d.path<>i.path AND d.suspect=0`+scope+")", params...)
	}
	if q.Get("integrity") == "1" {
		add("i.suspect=1")
	}
	if key := q.Get("match"); key != "" {
		require(validHex(key, 32), 400, "Invalid file fingerprint")
		add("i.content<>'' AND i.content=? AND i.suspect=0", strings.ToLower(key))
	}
	if date := q.Get("taken"); date != "" {
		_, e := time.Parse("2006-01-02", date)
		require(e == nil, 400, "Invalid capture date")
		add("substr(json_extract(nullif(i.metadata,''),'$.captured'),1,10)=?", date)
	}
	tags := strings.Fields(strings.ToLower(q.Get("tags")))
	require(len(tags) <= 32, 400, "Use at most 32 metadata terms")
	for _, tag := range tags {
		add("instr(i.tags,?)>0", tag)
	}
	raw := q.Get("cursor")
	after := decodeCursor(raw)
	var total int
	var page []item
	scanPhotos := photos.scan()
	if !scanPhotos {
		check(s.db.QueryRowContext(r.Context(), "SELECT count(*) FROM file_index i WHERE "+where, args...).Scan(&total))
	}
	// Folder totals depend on the viewer. Use the live comparator for those
	// candidates, then fill the remainder of the page with SQL-ordered files.
	// Once the cursor is a file, subsequent pages need no folder lookups.
	if scanPhotos || photos.sortSizes != nil && (raw == "" || after.Dir) {
		candidates := where
		if !scanPhotos {
			candidates += " AND i.dir=1"
		}
		// Release each query before the separate batched metadata lookup.
		selected, count, next := v.selectPage(r, false, photos, func(visit func(item)) {
			after := ""
			stale := false
			defer func() {
				if stale {
					s.refreshIndex(v.ID)
				}
			}()
			query := "SELECT i.path,i.stamp,i.content FROM file_index i WHERE " + candidates + " AND i.path>? ORDER BY i.path LIMIT 512"
			type candidate struct{ path, stamp, content string }
			var file candidate
			var batch []candidate
			for {
				check(r.Context().Err())
				batch = batch[:0]
				for row := range s.query(query, append(args, after)...) {
					check(row.Scan(&file.path, &file.stamp, &file.content))
					batch = append(batch, file)
				}
				for _, file := range batch {
					after = file.path
					if !v.permits(after, need) {
						total--
						continue
					}
					st, err := visibleEntry(v.Root, after)
					if err != nil || st == nil || stamp(st) != file.stamp {
						stale = true
						total--
						continue
					}
					it := liveItem(after, st)
					if duplicates {
						it.Duplicate = file.content
					}
					visit(it)
				}
				if len(batch) < 512 {
					break
				}
			}
		})
		if scanPhotos {
			return selected, count, next
		}
		if next != "" {
			return selected, total, next
		}
		page = selected
		add("i.dir=0")
	}
	columns := []string{"i.folded", "i.path"}
	values := []any{strings.ToLower(after.Name), after.Path}
	prefix := func(column string, value any) {
		columns = append([]string{column}, columns...)
		values = append([]any{value}, values...)
	}
	switch q.Get("sort") {
	case "modified":
		prefix("i.modified", after.Modified)
	case "size":
		prefix("i.size", after.Size)
	case "type":
		prefix("i.ext", path.Ext(after.Name))
	}
	if duplicates {
		prefix("i.content", after.Duplicate)
	}
	direction, cmp := " ASC", ">"
	if q.Get("desc") == "1" {
		direction, cmp = " DESC", "<"
	}
	if raw != "" {
		add("(i.dir<? OR (i.dir=? AND ("+strings.Join(columns, ",")+")"+cmp+"("+strings.Repeat("?,", len(columns)-1)+"?)))", append([]any{after.Dir, after.Dir}, values...)...)
	}
	order := "i.dir DESC," + strings.Join(columns, direction+",") + direction
	rows := checked(s.db.QueryContext(r.Context(), "SELECT i.path,i.name,i.dir,i.size,i.modified,i.stamp,i.content FROM file_index i WHERE "+where+" ORDER BY "+order, args...))
	defer rows.Close()
	if page == nil {
		page = make([]item, 0, pageSize)
	}
	stale := false
	defer func() {
		if stale {
			s.refreshIndex(v.ID)
		}
	}()
	var it item
	var want, key string
	for rows.Next() {
		check(rows.Scan(&it.Path, &it.Name, &it.Dir, &it.Size, &it.Modified, &want, &key))
		// Do not disclose a cached result if it now points through a link,
		// has been replaced, or is no longer a visible filesystem object.
		if !v.permits(it.Path, need) {
			total--
			continue
		}
		st, err := visibleEntry(v.Root, it.Path)
		if err != nil || st == nil || stamp(st) != want || st.IsDir() != it.Dir {
			stale = true
			total--
			continue
		}
		if len(page) == pageSize {
			return page, total, encodeCursor(page[pageSize-1])
		}
		if duplicates {
			it.Duplicate = key
		}
		it.stamp = want
		page = append(page, it)
	}
	check(rows.Err())
	return page, total, ""
}
