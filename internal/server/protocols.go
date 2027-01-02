package server

import (
	"context"
	"io/fs"
	"net"
	"os"
	"strings"
	"sync"
	"time"
)

type protocolConfig struct {
	dav         bool
	reserved    map[string]bool
	drives      mountDrives
	locksMu     sync.RWMutex
	locks       davLocks
	finder      *finderStore // Protected by Server.mu.
	writers     chan struct{}
	listings    chan struct{}
	proxy       net.IP
	listener    net.Listener
	fingerprint string
}

func (s *Server) startProtocols(ui fs.FS, workspacePaths []string) {
	s.protocols.writers = make(chan struct{}, 24)
	s.protocols.listings = make(chan struct{}, 6)

	if peer := os.Getenv("LUNARIS_DAV_PROXY"); peer != "" {
		s.protocols.proxy = net.ParseIP(peer)
		require(s.protocols.proxy != nil && !s.protocols.proxy.IsUnspecified(), 400, "LUNARIS_DAV_PROXY requires a single proxy IP")
	}
	if envFlag("LUNARIS_WEBDAV") {
		for _, public := range s.Config.origins {
			require(public.Scheme == "https" || loopback(public.Hostname()), 400, "WebDAV requires an HTTPS public URL or loopback")
		}
		s.protocols.dav = true
		store, err := openFinderStore(s.Config.Data)
		if err != nil {
			s.Logger().Error("Finder metadata storage unavailable", "reason", logReason(err))
		}
		s.protocols.finder = store
	}
	addr := os.Getenv("LUNARIS_SFTP_LISTEN")
	if s.protocols.dav || addr != "" {
		// Keep the same drive paths even if the other protocol is enabled later.
		s.protocols.reserved = reservedMountNames(ui, workspacePaths)
		s.refreshMountDrives()
	}
	if addr != "" {
		s.startSFTP(addr)
	}
}

func (s *Server) protocolInfo() object {
	out := object{}
	if s.protocols.dav {
		out["webdav"] = "/"
	}
	if s.protocols.listener != nil {
		out["sftp"] = s.protocols.listener.Addr().String()
		out["fingerprint"] = s.protocols.fingerprint
	}
	return out
}

type mount struct {
	s      *Server
	secret string
}

// Never cache user rights on a mount. A password, account or grant can be
// revoked while an SSH connection or a staged upload is still open.
func (m mount) withUser(ctx context.Context, mutate bool, fn func(user)) {
	check(ctx.Err())
	s := m.s
	s.rootsMu.RLock()
	defer s.rootsMu.RUnlock()
	if mutate {
		s.mu.Lock()
		defer s.mu.Unlock()
	}
	u := s.deviceUser(m.secret)
	require(u.ID != "", 401, "App password required")
	u.home = s.openHome(u.ID)
	if u.home != nil {
		defer u.home.Root.Close()
	}
	fn(u)
}

func mountPath(name string) (vid, p string) {
	require(strings.HasPrefix(name, "/"), 400, "Invalid path")
	name = strings.TrimPrefix(name, "/")
	if name == "" {
		return "", ""
	}
	vid, p, _ = strings.Cut(strings.TrimSuffix(name, "/"), "/")
	require(safeName(vid), 400, "Invalid drive")
	valid(p)
	return
}

func (m mount) access(u user, vid, p string, rights int) volume {
	v := m.s.access(u, vid, List|rights)
	require(v.permits(p, List|rights), 403, "Permission denied")
	return v
}

// Return only metadata visible to a mounted client. Never forward the host's
// uid, gid, mode, device number, inode or storage path.
type mountInfo struct {
	name    string
	driveID string // Internal identity for permission checks on an open directory.
	mode    fs.FileMode
	size    int64
	mtime   time.Time
	etag    string
}

func (i mountInfo) Name() string       { return i.name }
func (i mountInfo) Size() int64        { return i.size }
func (i mountInfo) Mode() fs.FileMode  { return i.mode }
func (i mountInfo) ModTime() time.Time { return i.mtime }
func (i mountInfo) IsDir() bool        { return i.mode.IsDir() }
func (i mountInfo) Sys() any           { return nil }

func (drives mountDrives) stat(v volume, p string, info fs.FileInfo) mountInfo {
	i := mountInfo{name: info.Name(), mtime: info.ModTime(), driveID: v.ID}
	if p == "" {
		i.name = drives.name(v.ID)
	}
	if info.IsDir() {
		i.mode = fs.ModeDir | 0500
	} else {
		i.size = info.Size()
		i.etag = `"` + digest(stamp(info)) + `"`
		if v.permits(p, Read) {
			i.mode |= 0400
		}
	}
	if v.permits(p, Write) {
		i.mode |= 0200
	}
	return i
}

func (m mount) list(ctx context.Context, name string, children bool) (info mountInfo, list []os.FileInfo) {
	drive, p := mountPath(name)
	m.withUser(ctx, false, func(u user) {
		drives := m.s.mountDrives(u)
		if drive == "" {
			info = mountInfo{name: "/", mode: fs.ModeDir | 0500, mtime: time.Unix(0, 0)}
			if children {
				for _, v := range m.s.volumes(u) {
					if v.Rights&List != 0 && v.permits("", List) {
						list = append(list, drives.stat(v, "", v.inspect("", false)))
					}
				}
			}
			return
		}
		v := m.access(u, drives.id(drive), p, List)
		info = drives.stat(v, p, v.inspect(p, false))
		if !children || !info.IsDir() {
			return
		}
		v.walk(ctx, p, false, func(child string, st fs.FileInfo) {
			if !v.permits(child, List) {
				return
			}
			require(len(list) < 100000, 507, "Too many entries for a mounted folder")
			list = append(list, drives.stat(v, child, st))
		})
	})
	return
}

type mountReader struct {
	down *pacing
	mount
	ctx    context.Context
	vid, p string
	file   *os.File
	info   fs.FileInfo
}

func (m mount) open(ctx context.Context, name string) *mountReader {
	drive, p := mountPath(name)
	r := &mountReader{mount: m, ctx: ctx, p: p}
	m.withUser(ctx, false, func(u user) {
		r.vid = m.s.mountDrives(u).id(drive)
		v := m.access(u, r.vid, p, Read)
		r.info = v.inspect(p, false)
		require(r.info.Mode().IsRegular(), 409, "Select a file")
		f, err := v.Root.Open(p)
		check(err)
		st, err := f.Stat()
		if err != nil || !os.SameFile(st, r.info) {
			f.Close()
			fail(409, "File changed")
		}
		r.down = m.s.limits(u.ID).down.admin
		r.file = f
	})
	return r
}

func (r *mountReader) readAt(b []byte, off int64) (int, error) {
	r.withUser(r.ctx, false, func(u user) {
		v := r.access(u, r.vid, r.p, Read)
		st := v.inspect(r.p, false)
		require(os.SameFile(st, r.info) && stamp(st) == stamp(r.info), 409, "File changed")
	})
	r.down.streams.Add(1)
	defer r.down.streams.Add(-1)
	n, err := r.file.ReadAt(b, off)
	if n > 0 {
		check(r.down.wait(r.ctx, n))
		r.down.bytes.Add(int64(n))
	}
	return n, err
}

func (m mount) mutate(ctx context.Context, op, name, target string, d *davRequest) (replaced bool) {
	drive, p := mountPath(name)
	require(p != "", 403, "Select an item")
	m.withUser(ctx, true, func(u user) {
		drives := m.s.mountDrives(u)
		vid := drives.id(drive)
		rights := map[string]int{"mkdir": Write, "move": Move | Write, "copy": Read | Write, "delete": Delete, "remove": Delete, "rmdir": Delete}[op]
		require(rights != 0, 405, "Unsupported operation")
		v := m.access(u, vid, p, rights)
		st := v.inspect(p, op == "mkdir")
		if d != nil {
			davConditions(d.header, st)
		}
		locks := m.s.activeDAVLocks()
		accepted := d.evaluate(locks, u, v, p, st)
		v.davTokens = accepted
		var release []string
		if op != "copy" && len(locks) > 0 {
			src := davKey(vid, p)
			for key := range locks {
				if withinPath(src, key) {
					m.s.requireDAVToken(key, accepted)
					release = append(release, key)
				}
			}
		}
		dest := ""
		previous := ""
		emptyOnly := false
		switch op {
		case "mkdir":
			require(v.inspect(parent(p), false).IsDir(), 409, "Missing parent")
		case "move", "copy":
			destDrive, to := mountPath(target)
			require(drives.id(destDrive) == vid && to != "", 403, "Choose a path on the same drive")
			require(v.permits(to, List|Write), 403, "Permission denied")
			if d != nil && st.Mode().IsRegular() {
				m.s.checkDAVFileWrite(to)
			}
			require(v.inspect(parent(to), false).IsDir(), 409, "Missing parent")
			m.s.requireDAVToken(davKey(vid, to), accepted)
			if old := v.inspect(to, true); old != nil {
				require(op == "move" && d != nil && d.overwrite && st.Mode().IsRegular() && old.Mode().IsRegular(), 412, "Destination exists")
				previous = linkIdentity(old)
			}
			if op == "copy" && st.IsDir() && d != nil {
				require(d.header.Get("Depth") != "0", 400, "Folder copy requires full depth")
			}
			dest = to
		case "remove", "rmdir":
			require(st.IsDir() == (op == "rmdir"), 409, "Wrong item type")
			emptyOnly = true
			op = "delete"
		}
		defer m.s.refreshIndex(vid)
		if previous != "" {
			m.s.replaceItem(ctx, u, v, v, p, dest, previous, true)
			replaced = true
		} else {
			m.s.mutateOne(ctx, u, v, op, p, dest, emptyOnly)
		}
		for _, key := range release {
			m.s.setDAVLock(key, davLock{})
		}
	})
	return replaced
}
