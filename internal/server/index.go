package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path"
	"strings"
	"sync"
	"time"
)

// The inventory is disposable. It neither creates nor owns durable file IDs.
// Separate workers keep a large media file from blocking discovery of new names.
type fileIndex struct {
	cancel          context.CancelFunc
	wake, enrich    chan struct{}
	mu              sync.Mutex
	dirty, scanning map[string]bool
	processing      string
}

func signalIndex(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

// An empty ID asks for all drives (startup or a change to the volume list).
func (s *Server) refreshIndex(id string) {
	i := &s.index
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.dirty != nil {
		i.dirty[id] = true
		signalIndex(i.wake)
	}
}

func (s *Server) indexBusy(id string) (bool, bool) {
	i := &s.index
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.dirty[""] || i.dirty[id] || i.scanning[""] || i.scanning[id], i.processing == id
}

// Spot changes from other applications as people browse. Keep a single
// bounded query per displayed page instead of watching every directory.
func (s *Server) checkListedEntries(id string, page []item) {
	if len(page) == 0 {
		return
	}
	args := make([]any, len(page)+1)
	args[0] = id
	listed := make(map[string]*item, len(page))
	for i := range page {
		args[i+1] = page[i].Path
		listed[page[i].Path] = &page[i]
	}
	var p string
	var size, modified int64
	for row := range s.query("SELECT path,size,modified FROM file_index WHERE vid=? AND path IN ("+strings.Repeat("?,", len(page)-1)+"?)", args...) {
		check(row.Scan(&p, &size, &modified))
		if it := listed[p]; it != nil && size == it.Size && modified == it.Modified {
			delete(listed, p)
		}
	}
	if len(listed) > 0 {
		s.refreshIndex(id)
	}
}

func (s *Server) startIndex() {
	ctx, cancel := context.WithCancel(context.Background())
	i := &s.index
	i.cancel, i.wake, i.enrich = cancel, make(chan struct{}, 1), make(chan struct{}, 1)
	i.dirty = make(map[string]bool)
	s.startThumbnails(ctx)
	s.wg.Go(func() {
		tick := time.NewTicker(5 * time.Minute)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				s.refreshIndex("")
				continue
			case <-i.wake:
				// Coalesce rapid operations (a directory upload, for example).
				select {
				case <-ctx.Done():
					return
				case <-time.After(450 * time.Millisecond):
				}
			}
			i.mu.Lock()
			work := i.dirty
			i.scanning, i.dirty = work, make(map[string]bool)
			i.mu.Unlock()
			s.indexPass(ctx, work)
			i.mu.Lock()
			i.scanning = nil
			i.mu.Unlock()
			signalIndex(i.enrich)
			if c := s.media.disk; c != nil {
				// This is the sole producer. Merge pending drives without
				// making discovery wait for a long thumbnail pass.
				select {
				case pending := <-c.scan:
					maps.Copy(work, pending)
				default:
				}
				c.scan <- work
			}
		}
	})
	s.wg.Go(func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-i.enrich:
				s.indexPass(ctx, nil)
			}
		}
	})
	if s.settings.Load().Revision > 0 {
		s.refreshIndex("")
	}
}

const indexVolumes = `SELECT v.id,v.root,v.location,coalesce(h.uid,'') owner
 FROM volumes v LEFT JOIN homes h ON h.vid=v.id LEFT JOIN users u ON u.id=h.uid
 WHERE v.enabled=1 AND (h.uid IS NULL OR u.disabled=0)`

func (s *Server) indexPass(ctx context.Context, work map[string]bool) {
	defer func() {
		if e := recover(); e != nil && ctx.Err() == nil {
			s.Logger().Error("Index scan failed", "reason", logReason(e))
		}
	}()
	if s.settings.Load().Revision == 0 {
		return
	}
	for _, row := range s.rows(indexVolumes) {
		if ctx.Err() != nil {
			return
		}
		id := row["id"].(string)
		if work != nil && !work[""] && !work[id] {
			continue
		}
		s.indexDrive(ctx, row, work == nil)
	}
}

// Resolve a private home through its owner. Pin an independent descriptor for
// shared drives so slow reads do not hold rootsMu or prevent administration.
func (s *Server) indexRoot(row object) *os.Root {
	if uid := row["owner"].(string); uid != "" {
		if v := s.openHome(uid); v != nil {
			if v.ID == row["id"] {
				return v.Root
			}
			v.Root.Close()
		}
		return nil
	}
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	root := s.roots[row["root"].(string)]
	if root == nil || !mounted(root, row["location"].(string), s.marker(root.Name())) {
		return nil
	}
	pin := checked(root.OpenRoot("."))
	return pin
}

func (s *Server) indexDrive(ctx context.Context, row object, enrich bool) {
	id := row["id"].(string)
	defer func() {
		if e := recover(); e != nil && ctx.Err() == nil {
			// A concurrent detach legitimately removes all dependent rows.
			if result, err := s.db.Exec("UPDATE index_status SET failed=1 WHERE vid=?", id); err == nil {
				if n, _ := result.RowsAffected(); n > 0 {
					s.Logger().Error("Drive indexing failed", "volume", logID(id), "reason", logReason(e))
				}
			}
		}
	}()
	run(s.db, "INSERT OR IGNORE INTO index_status(vid) SELECT id FROM volumes WHERE enabled=1 AND id=?", id)
	root := s.indexRoot(row)
	if root == nil {
		return
	}
	defer root.Close()
	v := volume{ID: id, Root: root, Personal: row["owner"] != ""}
	if enrich {
		i := &s.index
		i.mu.Lock()
		i.processing = id
		i.mu.Unlock()
		defer func() { i.mu.Lock(); i.processing = ""; i.mu.Unlock() }()
		s.enrichIndex(ctx, v)
	} else {
		s.inventory(ctx, v)
	}
}

type indexEntry struct {
	name    string
	info    fs.FileInfo
	version string
}

// Stage just the names in a connection-local table. An interrupted walk never
// prunes unseen entries. No filesystem work is done inside write transactions.
func (s *Server) inventory(ctx context.Context, v volume) {
	rootInfo, e := v.Root.Lstat(".")
	check(e)
	tree := s.beginSizeInventory(v.ID, stamp(rootInfo))
	defer s.endSizeInventory(v.ID, tree)
	conn, e := s.db.Conn(ctx)
	check(e)
	defer conn.Close()
	_, e = conn.ExecContext(ctx, "CREATE TEMP TABLE IF NOT EXISTS index_seen(path TEXT PRIMARY KEY) WITHOUT ROWID; DELETE FROM index_seen")
	check(e)
	defer conn.ExecContext(context.Background(), "DROP TABLE IF EXISTS index_seen")
	batch := make([]indexEntry, 0, 128)
	flush := func() {
		if len(batch) == 0 {
			return
		}
		check(ctx.Err())
		tx, e := conn.BeginTx(ctx, nil)
		check(e)
		defer tx.Rollback()
		// Write the main database before reading it to avoid WAL snapshot upgrades.
		put, e := tx.Prepare(`INSERT INTO file_index(vid,path,name,folded,location,ext,dir,size,modified,stamp)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(vid,path) DO UPDATE SET
        dir=excluded.dir,size=excluded.size,modified=excluded.modified,stamp=excluded.stamp,
        content='',metadata='',tags='',verified=0,suspect=0
        WHERE file_index.stamp<>excluded.stamp OR file_index.dir<>excluded.dir`)
		check(e)
		defer put.Close()
		seen, e := tx.Prepare("INSERT OR IGNORE INTO index_seen VALUES(?)")
		check(e)
		defer seen.Close()
		for _, it := range batch {
			n, st := it.name, it.info
			_, err := put.Exec(v.ID, n, st.Name(), strings.ToLower(st.Name()), foldPath(n), path.Ext(st.Name()), st.IsDir(), st.Size(), st.ModTime().UnixMilli(), it.version)
			check(err)
			_, e := seen.Exec(n)
			check(e)
		}
		check(tx.Commit())
		batch = batch[:0]
	}
	v.walk(ctx, "", true, func(p string, st fs.FileInfo) {
		version := stamp(st)
		tree.observe(p, version, st)
		if len(p) > 4096 {
			return
		}
		batch = append(batch, indexEntry{p, st, version})
		if len(batch) == cap(batch) {
			flush()
		}
	})
	flush()
	_, e = conn.ExecContext(ctx, `DELETE FROM file_index WHERE vid=? AND NOT EXISTS(SELECT 1 FROM index_seen WHERE index_seen.path=file_index.path)`, v.ID)
	check(e)
	s.publishFolderSizes(ctx, conn, v.ID, tree)
	_, e = conn.ExecContext(ctx, "UPDATE index_status SET scanned=?,rootstamp=?,failed=0 WHERE vid=?", now(), stamp(rootInfo), v.ID)
	check(e)
}

// Identical to the web uploader's chunk layout. The digest includes size,
// chunk size and the ordered hashes and is never used as an access token.
func indexChunk(size int64) int64 {
	const unit = 4096 << 20
	return min(int64(32), max(int64(2), (size+unit-1)/unit)) << 20
}

func indexHash(ctx context.Context, f *os.File, size int64, buf []byte) (string, error) {
	chunk := indexChunk(size)
	key := sha256.New()
	fmt.Fprintf(key, "%d:%d:", size, chunk)
	var digest chunkDigest
	sum := sha256.New()
	for start := int64(0); start < size; start += chunk {
		sum.Reset()
		for n := min(chunk, size-start); n > 0; {
			if e := ctx.Err(); e != nil {
				return "", e
			}
			b := buf[:min(int64(len(buf)), n)]
			if _, e := io.ReadFull(f, b); e != nil {
				return "", e
			}
			sum.Write(b)
			n -= int64(len(b))
		}
		key.Write(digest.encode(sum))
	}
	return hex.EncodeToString(key.Sum(nil)), nil
}

func (s *Server) indexContent(ctx context.Context, v volume, p, want string, buf []byte, hash bool) (string, string, string, error) {
	st, e := sharedFile(v.Root, p)
	if e != nil {
		return "", "", "", e
	}
	if st == nil || stamp(st) != want {
		return "", "", "", fs.ErrNotExist
	}
	f, e := v.Root.Open(p)
	if e != nil {
		return "", "", "", e
	}
	defer f.Close()
	opened, e := f.Stat()
	if e != nil || !opened.Mode().IsRegular() || !os.SameFile(st, opened) {
		return "", "", "", fs.ErrNotExist
	}
	var key string
	if hash {
		key, e = indexHash(ctx, f, st.Size(), buf)
		if e != nil {
			return "", "", "", e
		}
	}
	metadata, tags := s.indexMedia(ctx, f, p)
	after, e := sharedFile(v.Root, p)
	if e != nil || after == nil || !os.SameFile(after, opened) || stamp(after) != want {
		return "", "", "", fs.ErrNotExist
	}
	return key, metadata, tags, nil
}

func (s *Server) enrichIndex(ctx context.Context, v volume) {
	var verify bool
	var requested int64
	check(s.db.QueryRow("SELECT verify,requested FROM index_status WHERE vid=?", v.ID).Scan(&verify, &requested))
	cutoff := requested
	if verify {
		cutoff = max(cutoff, time.Now().Add(-7*24*time.Hour).UnixNano())
	}
	buf := transferBuffers.Get().(*transferBuffer)
	defer transferBuffers.Put(buf)
	type candidate struct {
		path, stamp string
		rehash      bool
	}
	var file candidate
	batch := make([]candidate, 0, 64)
	after := ""
	for {
		check(ctx.Err())
		batch = batch[:0]
		for row := range s.query(`SELECT path,stamp,content='' OR verified<? FROM file_index WHERE vid=? AND dir=0 AND path>?
            AND (content='' OR metadata='' OR verified<?) ORDER BY path LIMIT 64`, cutoff, v.ID, after, cutoff) {
			check(row.Scan(&file.path, &file.stamp, &file.rehash))
			batch = append(batch, file)
		}
		if len(batch) == 0 {
			// Complete only the request consumed by this pass. A second
			// verification requested during hashing must stay pending.
			if requested > 0 {
				run(s.db, "UPDATE index_status SET requested=0 WHERE vid=? AND requested=? AND failed=0", v.ID, requested)
			}
			return
		}
		type record struct{ p, stamp, key, metadata, tags string }
		ready := make([]record, 0, 16)
		save := func() {
			if len(ready) == 0 {
				return
			}
			s.tx(func(t *sql.Tx) {
				for _, a := range ready {
					if a.key == "" {
						// A metadata upgrade must not reset verification or integrity flags.
						run(t, "UPDATE file_index SET metadata=?,tags=? WHERE vid=? AND path=? AND stamp=?", a.metadata, a.tags, v.ID, a.p, a.stamp)
						continue
					}
					run(t, `UPDATE file_index SET suspect=(content<>'' AND content<>?),
                        content=CASE WHEN content='' THEN ? ELSE content END,metadata=?,tags=?,verified=?
                        WHERE vid=? AND path=? AND stamp=?`, a.key, a.key, a.metadata, a.tags, time.Now().UnixNano(), v.ID, a.p, a.stamp)
				}
			})
			ready = ready[:0]
		}
		if !s.exists("SELECT 1 FROM ("+indexVolumes+") WHERE id=?", v.ID) {
			return
		}
		for _, file := range batch {
			check(ctx.Err())
			after = file.path
			key, meta, tags, e := s.indexContent(ctx, v, after, file.stamp, buf[:], file.rehash)
			if e != nil {
				if !errors.Is(e, fs.ErrNotExist) && ctx.Err() == nil {
					run(s.db, "UPDATE index_status SET failed=1 WHERE vid=?", v.ID)
				}
				continue
			}
			ready = append(ready, record{after, file.stamp, key, meta, tags})
			if len(ready) >= 16 {
				save()
			}
		}
		save()
	}
}

func (s *Server) indexRoutes() {
	s.storageRoute("GET /api/v1/index", func(w http.ResponseWriter, r *http.Request, u user) {
		v := s.access(u, r.URL.Query().Get("volume"), List)
		scanning, processing := s.indexBusy(v.ID)
		var scanned, total, hashed, files, suspect int64
		var failed, verify bool
		scanOptional(s.db.QueryRow("SELECT scanned,failed,verify FROM index_status WHERE vid=?", v.ID), &scanned, &failed, &verify)
		clause, args := v.indexScope("i", List|Read)
		check(s.db.QueryRow(`SELECT count(*),count(NULLIF(content,'')),count(*) FILTER(WHERE dir=0),coalesce(sum(suspect),0)
            FROM file_index i WHERE i.vid=?`+clause, append([]any{v.ID}, args...)...).Scan(&total, &hashed, &files, &suspect))
		if v.Rights&Read == 0 {
			hashed = 0
			suspect = 0
			processing = false
		}
		respond(w, object{"scanning": scanning, "processing": processing, "scanned": scanned, "failed": failed, "total": total, "files": files, "hashed": hashed, "suspect": suspect, "verify": verify, "manage": u.Admin || v.Personal})
	})
	s.storageRoute("POST /api/v1/index", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			Volume string
			Verify *bool
			Check  bool
		}
		decode(r, &in)
		v := s.access(u, in.Volume, List|Read)
		require(u.Admin || v.Personal, 403, "Only the drive administrator can refresh this index")
		s.tx(func(t *sql.Tx) {
			run(t, "INSERT OR IGNORE INTO index_status(vid) VALUES(?)", v.ID)
			if in.Verify != nil {
				run(t, "UPDATE index_status SET verify=? WHERE vid=?", *in.Verify, v.ID)
			}
			if in.Check {
				run(t, "UPDATE index_status SET requested=? WHERE vid=?", time.Now().UnixNano(), v.ID)
			}
		})
		s.refreshIndex(v.ID)
		respond(w, true)
	})
}
