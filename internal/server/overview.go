package server

import (
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

func (s *Server) ConnState(_ net.Conn, state http.ConnState) {
	switch state {
	case http.StateNew:
		s.connections.Add(1)
	case http.StateClosed, http.StateHijacked:
		s.connections.Add(-1)
	}
}

func capacity(name, location string) object {
	var st syscall.Statfs_t
	if syscall.Statfs(location, &st) != nil {
		return object{"name": name, "unavailable": true}
	}
	return object{"name": name, "total": st.Blocks * uint64(st.Bsize), "free": min(st.Blocks, uint64(max(0, int64(st.Bavail)))) * uint64(st.Bsize)}
}

// Keep frequent samples independent of drive contents. Return cumulative
// counters so different observers don't reset one another's samples.
func (s *Server) overview(w http.ResponseWriter, r *http.Request, u user) {
	require(u.Admin, 403, "Administrator required")
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	var cpu syscall.Rusage
	check(syscall.Getrusage(syscall.RUSAGE_SELF, &cpu))
	var sent, received int64
	streams := []object{}
	s.bandwidth.Range(func(key, value any) bool {
		b := value.(*bandwidth)
		up, down := b.up.streams.Load(), b.down.streams.Load()
		uploaded, downloaded := b.up.bytes.Load(), b.down.bytes.Load()
		sent += downloaded
		received += uploaded
		if up+down > 0 {
			var name string
			check(s.db.QueryRow("SELECT coalesce((SELECT name FROM users WHERE id=?),'Former user')", key).Scan(&name))
			streams = append(streams, object{"id": key, "name": name, "uploads": up, "downloads": down, "received": uploaded, "sent": downloaded})
		}
		return true
	})
	slices.SortFunc(streams, func(a, b object) int { return strings.Compare(a["id"].(string), b["id"].(string)) })
	disks := []object{capacity("Server data", s.Config.Data)}
	for i, row := range s.rows(activePrivateMounts) {
		base := row["base"].(string)
		name := homeName
		if i > 0 {
			name = fmt.Sprintf("%s (%d)", homeName, i+1)
		}
		if homeBaseReady(base, row["marker"].(string)) {
			disks = append(disks, capacity(name, base))
		} else {
			disks = append(disks, object{"name": name, "unavailable": true})
		}
	}
	drives := s.rows(`SELECT v.id,v.name,v.root,v.location,coalesce(m.marker,'') marker,coalesce(i.scanned,0) scanned,coalesce(i.failed,0) failed,coalesce(i.verify,0) verify,coalesce(i.requested,0)<>0 requested,(SELECT count(*) FROM file_index WHERE vid=v.id AND suspect=1) suspect
 FROM volumes v LEFT JOIN index_status i ON i.vid=v.id LEFT JOIN storage_markers m ON m.location=v.location
 WHERE v.enabled=1 AND v.id NOT IN(SELECT vid FROM homes) ORDER BY v.name`)
	for _, d := range drives {
		d["scanning"], d["processing"] = s.indexBusy(d["id"].(string))
		root := s.roots[d["root"].(string)]
		if root == nil || !mounted(root, d["location"].(string), d["marker"].(string)) {
			disks = append(disks, object{"name": d["name"], "unavailable": true})
		} else {
			disks = append(disks, capacity(d["name"].(string), root.Name()))
		}
		delete(d, "root")
		delete(d, "location")
		delete(d, "marker")
	}
	thumbs := object{"available": false}
	if c := s.media.disk; c != nil {
		c.mu.Lock()
		thumbs = c.status()
		c.mu.Unlock()
	}
	private := s.rows(`SELECT count(*) total,coalesce(sum(i.failed),0) failed FROM homes h LEFT JOIN index_status i ON h.vid=i.vid`)[0]
	healthy := true
	for _, d := range disks {
		if d["unavailable"] == true {
			healthy = false
		}
	}
	respond(w, object{"sample": time.Since(s.started).Milliseconds(), "cpu": (cpu.Utime.Nano() + cpu.Stime.Nano()) / 1e6, "memory": mem.HeapAlloc,
		"connections": s.connections.Load(), "requests": s.requests.Load() - 1, "sent": sent, "received": received, "streams": streams, "healthy": healthy,
		"disks": disks, "indexes": drives, "private": private, "thumbnails": thumbs})
}

func (s *Server) storageAnalysis(w http.ResponseWriter, r *http.Request, u user) {
	require(u.Admin, 403, "Administrator required")
	q := r.URL.Query()
	v := s.access(u, q.Get("volume"), List|Read)
	p := q.Get("path")
	valid(p)
	require(v.inspect(p, false).IsDir(), 400, "Choose a folder")
	prefix := ""
	if p != "" {
		prefix = p + "/"
	}
	clause, args := v.indexScope("i", List|Read)
	filter := " FROM file_index i WHERE vid=? AND dir=0 AND instr(i.path,?)=1" + clause
	args = append([]any{v.ID, prefix}, args...)
	totals := s.rows("SELECT count(*) files,coalesce(sum(size),0) bytes,count(nullif(content,'')) hashed,coalesce(sum(suspect),0) suspect"+filter, args...)[0]
	types := s.rows("SELECT lower(ext) name,count(*) files,sum(size) bytes"+filter+" GROUP BY lower(ext) ORDER BY bytes DESC,name LIMIT 20", args...)
	folders := s.rows(`WITH children AS (SELECT substr(path,length(?)+1) rel,size`+filter+`)
 SELECT substr(rel,1,instr(rel,'/')-1) name,sum(size) bytes,count(*) files FROM children WHERE instr(rel,'/')>0 GROUP BY 1 ORDER BY bytes DESC,name LIMIT 20`, append([]any{prefix}, args...)...)
	dupes := s.rows(`SELECT count(*) groupsCount,coalesce(sum(n-1),0) copies,coalesce(sum(extra),0) bytes FROM
 (SELECT count(*) n,sum(size)-max(size) extra`+filter+" AND content<>'' AND suspect=0 GROUP BY content HAVING count(*)>1)", args...)[0]
	history := s.rows(`SELECT kind,count(*) files,sum(size) bytes FROM retained WHERE vid=? AND state='stored' AND instr(path,?)=1 GROUP BY kind ORDER BY kind`, v.ID, prefix)
	info := s.rows("SELECT scanned,failed FROM index_status WHERE vid=?", v.ID)
	respond(w, object{"totals": totals, "types": types, "folders": folders, "duplicates": dupes, "retained": history, "index": info})
}

// This cache is for display only. Quota and mutation checks always walk
// their own trees. The key includes the effective folder restrictions.
type folderSizes struct {
	generation atomic.Uint64
	mu         sync.Mutex
	entries    map[folderSizeKey]sizeSummary
}

type folderSizeKey struct {
	scope, path, stamp string
}

type sizeSummary struct {
	Bytes    int64 `json:"bytes"`
	Files    int   `json:"files"`
	Folders  int   `json:"folders"`
	Measured int64 `json:"measured"`
}

func (c *folderSizes) scope(uid string, v volume) string {
	return digest(jsonText([]any{uid, v.ID, v.hide, v.restricted, c.generation.Load()}))
}

func (c *folderSizes) cached(key folderSizeKey) (sizeSummary, bool) {
	c.mu.Lock()
	summary, ok := c.entries[key]
	c.mu.Unlock()
	return summary, ok && summary.Measured+30 > now()
}

// Use the listing's existing stamps. A cache miss must never start a walk.
func (c *folderSizes) annotate(uid string, v volume, items []item) {
	var scope string
	for i := range items {
		it := &items[i]
		if !it.Dir {
			continue
		}
		if scope == "" {
			scope = c.scope(uid, v)
		}
		if summary, ok := c.cached(folderSizeKey{scope, it.Path, it.stamp}); ok {
			size := summary.Bytes
			it.FolderSize = &size
		}
	}
}

func (s *Server) folderSize(w http.ResponseWriter, r *http.Request, u user) {
	q := r.URL.Query()
	v := s.access(u, q.Get("volume"), List)
	p := q.Get("path")
	st := v.inspect(p, false)
	if !st.IsDir() {
		respond(w, st.Size())
		return
	}
	c := &s.sizes
	key := folderSizeKey{c.scope(u.ID, v), p, stamp(st)}
	summary, ok := c.cached(key)
	if !ok || q.Has("refresh") {
		summary = sizeSummary{}
		v.walk(r.Context(), p, true, func(_ string, f fs.FileInfo) {
			if f.IsDir() {
				summary.Folders++
			} else {
				summary.Files++
				summary.Bytes += f.Size()
			}
		})
		summary.Measured = now()
		c.mu.Lock()
		if c.entries == nil || len(c.entries) >= 512 {
			c.entries = make(map[folderSizeKey]sizeSummary)
		}
		c.entries[key] = summary
		c.mu.Unlock()
	}
	if q.Has("details") {
		respond(w, summary)
	} else {
		respond(w, summary.Bytes)
	}
}
