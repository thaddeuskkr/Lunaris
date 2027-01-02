package server

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"io/fs"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// File locks belong to one app password. Keep the original spelling for
// DAV:lockroot, but protect case and normalization aliases on macOS too.
// All mutations, including the last check before publication, hold Server.mu.
type davLocks map[string]davLock

type davLock struct {
	name, device, token, depth string
	owner                      *davOwner
	until                      time.Time
}

func davKey(vid, p string) string { return vid + "/" + foldPath(p) }

const davLockedMessage = "A file is locked by WebDAV. Try again after the file is closed."

// Load before starting workers, even if the DAV listener has been disabled.
// A reboot must neither shorten a lease nor give it a new timeout. The
// periodic sweep also drops expired leases and reconciles credential cascades.
func (s *Server) loadDAVLocks() {
	run(s.db, `DELETE FROM webdav_locks WHERE expires<=? OR NOT EXISTS (
 SELECT 1 FROM app_passwords d JOIN users u ON u.id=d.uid
 WHERE d.id=webdav_locks.device AND u.disabled=0 AND (d.expires=0 OR d.expires>?))`, time.Now().UnixMilli(), now())
	locks := make(davLocks)
	for row := range s.query("SELECT key,name,device,token,depth,owner,expires FROM webdav_locks") {
		var l davLock
		var key, owner string
		var expires int64
		check(row.Scan(&key, &l.name, &l.device, &l.token, &l.depth, &owner, &expires))
		check(json.Unmarshal([]byte(owner), &l.owner))
		l.until = time.UnixMilli(expires)
		locks[key] = l
	}
	s.protocols.locksMu.Lock()
	s.protocols.locks = locks
	s.protocols.locksMu.Unlock()
}

// Writers hold Server.mu. Commit before publishing the in-memory index or
// acknowledging the request. Listings never wait for disk I/O under locksMu.
func (s *Server) setDAVLock(key string, l davLock) {
	if l.token == "" {
		run(s.db, "DELETE FROM webdav_locks WHERE key=?", key)
	} else {
		vid, _ := mountPath(l.name)
		res := run(s.db, `INSERT INTO webdav_locks(key,vid,device,name,token,depth,owner,expires)
 SELECT ?,?,id,?,?,?,?,? FROM app_passwords WHERE id=? AND (expires=0 OR expires>?)
 ON CONFLICT(key) DO UPDATE SET expires=excluded.expires WHERE token=excluded.token`,
			key, vid, l.name, l.token, l.depth, jsonText(l.owner), l.until.UnixMilli(), l.device, now())
		require(rowsAffected(res) == 1, 401, "App password required")
	}
	s.protocols.locksMu.Lock()
	defer s.protocols.locksMu.Unlock()
	if l.token == "" {
		delete(s.protocols.locks, key)
	} else {
		s.protocols.locks[key] = l
	}
}

func (s *Server) davDeviceLive(device string) bool {
	return s.exists(`SELECT 1 FROM app_passwords d JOIN users u ON u.id=d.uid
 WHERE d.id=? AND (d.expires=0 OR d.expires>?) AND u.disabled=0`, device, now())
}

// Expose only the deadline, never the lock token, owner or device.
func (s *Server) davLockExpiry(v volume, p string) int64 {
	s.protocols.locksMu.RLock()
	if len(s.protocols.locks) == 0 {
		s.protocols.locksMu.RUnlock()
		return 0
	}
	l := s.protocols.locks[davKey(v.ID, v.indexPath(p))]
	s.protocols.locksMu.RUnlock()
	if l.token != "" && !v.davTokens[l.token] && time.Now().Before(l.until) && s.davDeviceLive(l.device) {
		return l.until.UnixMilli()
	}
	return 0
}

func (s *Server) markDAVLock(it *item, v volume, p string) {
	if !it.Dir {
		it.WebDAVLockExpires = s.davLockExpiry(v, p)
		it.WebDAVLocked = it.WebDAVLockExpires != 0
	}
}

// Hints can race with a new lock. Mutations check again under Server.mu.
// Only a WebDAV request can carry tokens verified by davRequest.evaluate.
func (s *Server) davLocked(v volume, p string, tree bool) bool {
	if !tree {
		return s.davLockExpiry(v, p) != 0
	}
	key := davKey(v.ID, v.indexPath(p))
	// Moving or removing a folder also changes every locked child.
	var devices map[string]bool
	at := time.Now()
	s.protocols.locksMu.RLock()
	for k, l := range s.protocols.locks {
		if withinPath(key, k) && !v.davTokens[l.token] && at.Before(l.until) {
			if devices == nil {
				devices = make(map[string]bool)
			}
			devices[l.device] = true
		}
	}
	s.protocols.locksMu.RUnlock()
	for device := range devices {
		if s.davDeviceLive(device) {
			return true
		}
	}
	return false
}

func (s *Server) guardDAV(v volume, p string, tree bool) {
	require(!s.davLocked(v, p, tree), 423, davLockedMessage)
}

func (s *Server) activeDAVLocks() davLocks {
	locks := s.protocols.locks
	now := time.Now()
	for _, l := range locks {
		if !l.until.After(now) {
			s.loadDAVLocks()
			return s.protocols.locks
		}
	}
	return locks
}

// Copy only the requested file or immediate children. Streaming a listing
// to a slow client must never hold the server's mutation lock.
func (s *Server) listDAVLocks(name string, dir bool) davLocks {
	vid, p := mountPath(name)
	if vid == "" {
		return nil
	}
	s.protocols.locksMu.RLock()
	defer s.protocols.locksMu.RUnlock()
	locks := s.protocols.locks
	if len(locks) == 0 {
		return nil
	}
	key := davKey(vid, p)
	if !dir {
		return davLocks{key: locks[key]}
	}
	prefix := strings.TrimSuffix(key, "/")
	out := make(davLocks)
	for k, l := range locks {
		if parent(k) == prefix {
			out[k] = l
		}
	}
	return out
}

// Don't leave a file locked by an expired or revoked credential. Consult
// SQLite only on a conflict, never once per file in a directory listing.
func (s *Server) requireDAVToken(key string, accepted map[string]bool) {
	l, ok := s.protocols.locks[key]
	if !ok || accepted[l.token] {
		return
	}
	if !s.davDeviceLive(l.device) {
		s.setDAVLock(key, davLock{})
		return
	}
	fail(423, davLockedMessage)
}

func (s *Server) checkMountedWrite(d *davRequest, u user, v volume, p string, st fs.FileInfo) map[string]bool {
	if d != nil {
		s.checkDAVFileWrite(p)
		davConditions(d.header, st)
	}
	accepted := d.evaluate(s.activeDAVLocks(), u, v, p, st)
	s.requireDAVToken(davKey(v.ID, p), accepted)
	return accepted
}

type davOwner struct {
	Text string `xml:",chardata"`
	Href string `xml:"href,omitempty"`
}

type davLockInfo struct {
	XMLName xml.Name `xml:"DAV: lockinfo"`
	Scope   struct {
		Exclusive *struct{} `xml:"DAV: exclusive"`
		Shared    *struct{} `xml:"DAV: shared"`
	} `xml:"DAV: lockscope"`
	Type struct {
		Write *struct{} `xml:"DAV: write"`
	} `xml:"DAV: locktype"`
	Owner *davOwner `xml:"DAV: owner"`
}

type davLockEntry struct {
	Scope struct{} `xml:"lockscope>exclusive"`
	Type  struct{} `xml:"locktype>write"`
}

type davActiveLock struct {
	davLockEntry
	Depth   string    `xml:"depth"`
	Owner   *davOwner `xml:"owner,omitempty"`
	Timeout string    `xml:"timeout"`
	Token   *davHref  `xml:"locktoken,omitempty"`
	Root    davHref   `xml:"lockroot"`
}

type davHref struct {
	Href string `xml:"href"`
}

type davDiscovery struct {
	XMLName xml.Name       `xml:"DAV: prop"`
	Active  *davActiveLock `xml:"lockdiscovery>activelock"`
}

func (l davLock) active(device string, remaining time.Duration, drive string) *davActiveLock {
	if remaining <= 0 {
		return nil
	}
	_, p := mountPath(l.name)
	root := url.URL{Path: "/" + drive}
	if p != "" {
		root.Path += "/" + p
	}
	seconds := int((remaining + time.Second - 1) / time.Second)
	out := &davActiveLock{Depth: l.depth, Timeout: "Second-" + strconv.Itoa(seconds), Root: davHref{root.EscapedPath()}}
	if device == l.device {
		out.Token = &davHref{l.token}
		out.Owner = l.owner
	}
	return out
}

func davTimeout(header string) time.Duration {
	const limit = time.Hour
	if header == "" {
		return 10 * time.Minute
	}
	for option := range strings.SplitSeq(header, ",") {
		value := strings.TrimSpace(option)
		if value == "Infinite" {
			return limit
		}
		if s, ok := strings.CutPrefix(value, "Second-"); ok {
			if n, err := strconv.ParseUint(s, 10, 32); err == nil && n > 0 {
				return min(time.Duration(n)*time.Second, limit)
			}
		}
	}
	fail(400, "Invalid lock timeout")
	return 0
}

func (m mount) lockDAV(w http.ResponseWriter, r *http.Request, name string, d *davRequest) {
	vid, p := mountPath(name)
	require((p != "" || m.s.finderRoot(r)) && !strings.HasSuffix(name, "/"), 403, "Select a file to lock")
	key := davKey(vid, p)
	var info davLockInfo
	var timeout time.Duration
	var unlock string
	refresh := false
	depth := r.Header.Get("Depth")
	if r.Method == "UNLOCK" {
		value := r.Header.Get("Lock-Token")
		require(len(r.Header.Values("Lock-Token")) == 1 && len(value) > 2 && value[0] == '<' && value[len(value)-1] == '>', 400, "Supply a Lock-Token")
		unlock = value[1 : len(value)-1]
	} else {
		timeout = davTimeout(r.Header.Get("Timeout"))
		body := davXMLBody(w, r)
		refresh = len(body) == 0
		if refresh {
			require(len(d.lists) == 1 && len(d.lists[0].terms) == 1 && !d.lists[0].terms[0].not && !d.lists[0].terms[0].etag, 400, "Refresh with one lock token")
		} else {
			if depth == "" {
				depth = "infinity"
			}
			require(depth == "0" || depth == "infinity", 400, "Use Depth 0 or infinity")
			require(xml.Unmarshal(bytes.TrimSpace(body), &info) == nil, 400, "Invalid lock request")
			require(info.Scope.Exclusive != nil && info.Scope.Shared == nil && info.Type.Write != nil, 400, "Only exclusive write locks are supported")
			if o := info.Owner; o != nil {
				o.Text = strings.TrimSpace(o.Text)
				require(len(o.Text)+len(o.Href) <= 1024, 400, "Lock owner too long")
			}
		}
	}

	status := http.StatusOK
	var result *davActiveLock
	m.withUser(r.Context(), true, func(u user) {
		v := m.access(u, vid, p, Write)
		var st fs.FileInfo
		allLocks := m.s.activeDAVLocks()
		locks, lockKey := allLocks, key
		if m.s.finderMetadata(r, r.URL.Path) {
			id, real := m.finderTarget(u, v, p, r, false)
			st = real
			if real == nil {
				f := m.s.finderStore().files[id]
				require(f != nil, 403, "Create Finder metadata before locking it")
				st, lockKey = f.info, f.lockKey()
				locks = davLocks{key: allLocks[lockKey]}
			}
		} else {
			require(p != "", 403, "Select a file to lock")
			st = v.inspect(p, true)
		}
		require(st == nil || st.Mode().IsRegular(), 403, "Only files can be locked")
		davConditions(r.Header, st)
		accepted := d.evaluate(locks, u, v, p, st)
		l := locks[key]
		switch {
		case unlock != "":
			require(l.token == unlock, 409, "Lock token does not match this file")
			require(l.device == u.device.id, 403, "Lock belongs to another device")
			m.s.setDAVLock(lockKey, davLock{})
			status = http.StatusNoContent
			return
		case refresh:
			require(accepted[l.token], 412, "Lock token does not match this file")
		default:
			if lockKey != key {
				m.s.requireDAVToken(lockKey, nil)
			}
			m.s.requireDAVToken(key, nil)
			count := 0
			for _, held := range allLocks {
				if held.device == u.device.id {
					count++
				}
			}
			require(count < 256 && len(allLocks) < 4096, 507, "Too many active locks")
			m.s.guardPaths(r.Context(), v, p)
			l = davLock{name: name, device: u.device.id, token: "opaquelocktoken:" + uuid.NewString(), depth: depth, owner: info.Owner}
			if st == nil {
				m.s.checkDAVFileWrite(p)
				dir := v.inspect(parent(p), true)
				require(dir != nil && dir.IsDir(), 409, "Missing parent folder")
				m.s.admitUpload(r.Context(), u, v, 0, "")
				run(m.s.db, "INSERT INTO admissions VALUES(?,?,?,0,?)", token(), vid, u.ID, now())
				m.s.mutateOne(r.Context(), u, v, "create", p, "", false)
				m.s.refreshIndex(vid)
				status = http.StatusCreated
			}
		}
		at := time.Now()
		if u.device.expires != 0 {
			timeout = min(timeout, time.Unix(u.device.expires, 0).Sub(at))
			require(timeout > 0, 401, "App password required")
		}
		l.until = at.Add(timeout)
		m.s.setDAVLock(lockKey, l)
		drive, _ := mountPath(r.URL.Path)
		result = l.active(u.device.id, timeout, drive)
	})
	if status == http.StatusNoContent {
		w.WriteHeader(status)
		return
	}
	if !refresh {
		w.Header().Set("Lock-Token", "<"+result.Token.Href+">")
	}
	w.Header().Set("Timeout", result.Timeout)
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(status)
	_ = xml.NewEncoder(w).Encode(davDiscovery{Active: result})
}
