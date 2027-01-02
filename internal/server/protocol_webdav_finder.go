package server

import (
	"cmp"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
	"time"
)

// Finder copies .DS_Store before the user's files. A 403 on that PUT aborts
// the entire folder copy (-8062). Keep these two names private to the account.
// Other AppleDouble files can hold resource forks and belong on the drive.
func (s *Server) finderMetadata(r *http.Request, name string) bool {
	return s.settings.Load().WebDAVBlockDSStore && strings.HasPrefix(r.UserAgent(), "WebDAVFS/") &&
		(strings.HasSuffix(name, "/.DS_Store") || strings.HasSuffix(name, "/._.DS_Store"))
}

func (s *Server) finderRoot(r *http.Request) bool {
	return (r.URL.Path == "/.DS_Store" || r.URL.Path == "/._.DS_Store") && s.finderMetadata(r, r.URL.Path)
}

// Finder saves a drive's view options one level above the drive. Keep this
// resource isolated by the visible drive set, so a restricted app password
// cannot read a layout that names other drives. Use a visible drive for the
// lock's volume foreign key. No root request can reach a drive mutation.
func (s *Server) finderRootScope(u user) (string, string) {
	var ids []string
	var writable, readable string
	for _, v := range s.volumes(u) {
		if !v.permits("", List) {
			continue
		}
		ids = append(ids, v.ID)
		if v.permits("", Read|Write|Delete) {
			writable = cmp.Or(writable, v.ID)
		}
		if v.permits("", Read) {
			readable = cmp.Or(readable, v.ID)
		}
	}
	require(len(ids) > 0, 403, "Permission denied")
	slices.Sort(ids)
	// A read-only drive in a mixed mount must not disable saving views.
	return cmp.Or(writable, readable, ids[0]), strings.Join(ids, "/")
}

func (m mount) serveFinderRoot(w http.ResponseWriter, r *http.Request, d *davRequest, account user) {
	var name string
	m.withUser(r.Context(), false, func(u user) {
		vid, _ := m.s.finderRootScope(u)
		name = "/" + vid
	})
	for i := range d.lists {
		require(d.lists[i].name == r.URL.Path, 412, "Condition is outside this resource")
		d.lists[i].name = name
	}
	if r.Method == "LOCK" || r.Method == "UNLOCK" {
		m.lockDAV(w, r, name, d)
		return
	}
	require(m.serveFinderMetadata(w, r, name, d, account), 403, "Only Finder metadata files are supported")
}

// The empty path is used only for the two synthetic mount-root resources.
func (m mount) finderTarget(u user, v volume, p string, r *http.Request, create bool) (string, fs.FileInfo) {
	if p == "" {
		require(m.s.finderRoot(r), 403, "Permission denied")
		vid, scope := m.s.finderRootScope(u)
		require(v.ID == vid, 409, "Drive list changed")
		return digest(strings.Join([]string{u.ID, "root", scope, r.URL.Path}, "\x00")), nil
	}
	real := v.inspect(p, true)
	dir := v.inspect(parent(p), true)
	require(dir != nil && dir.IsDir(), 409, "Missing parent folder")
	return m.s.finderKey(u.ID, v, p, dir, create && real == nil), real
}

func (s *Server) finderStore() *finderStore {
	store := s.protocols.finder
	require(store != nil, 503, "Finder metadata storage unavailable")
	return store
}

func (s *Server) deleteFinderFile(f *finderFile) {
	s.finderStore().remove(f)
	if s.protocols.locks[f.lockKey()].token != "" {
		s.setDAVLock(f.lockKey(), davLock{})
	}
}

// A request-local snapshot. Map the private lock to the requested DAV path
// only while evaluating this account's conditions and PROPFIND response.
type finderView struct {
	info  mountInfo
	locks davLocks
}

func (m mount) serveFinderMetadata(w http.ResponseWriter, r *http.Request, name string, d *davRequest, account user) bool {
	var rights int
	switch r.Method {
	case "PUT":
		require(r.Header.Get("Content-Range") == "", 400, "Partial PUT is unsupported")
		require(r.ContentLength <= finderMaxSize, 413, "Finder metadata too large")
		rights = Write
	case "DELETE":
		require(r.Header.Get("Depth") == "" || r.Header.Get("Depth") == "infinity", 400, "Full depth required")
		rights = Delete
	case "GET", "HEAD":
		rights = Read
	case "PROPFIND":
		rights = List
	default:
		return false
	}
	vid, p := mountPath(name)
	var key string
	var original *finderFile
	var view finderView
	var reader *os.File
	var tmp string
	checkTarget := func(u user, next *finderFile) {
		v := m.access(u, vid, p, rights)
		settings := m.s.settings.Load()
		if !settings.WebDAVBlockDSStore {
			require(next == nil, 409, "Destination changed")
			return
		}
		id, real := m.finderTarget(u, v, p, r, rights == Write && next == nil)
		if real != nil {
			// A real file takes precedence even if private storage is offline.
			if store := m.s.protocols.finder; store != nil && store.files[id] != nil {
				m.s.deleteFinderFile(store.files[id])
			}
			require(next == nil, 409, "Destination changed")
			return
		}
		store := m.s.finderStore()
		f := store.files[id]
		require(next == nil || key == id && original == f, 412, "Destination changed")
		var st fs.FileInfo
		locks := m.s.activeDAVLocks()
		davPath := davKey(vid, p)
		if f != nil {
			st = f.info
			view.info = f.info
			view.info.name, view.info.driveID = path.Base(r.URL.Path), vid
			if !v.permits(p, Write) {
				view.info.mode &^= 0200
			}
			view.locks = davLocks{davPath: locks[f.lockKey()]}
			if rights == Write {
				m.access(u, vid, p, Write|Delete)
			}
		}
		accepted := d.evaluate(view.locks, u, v, p, st)
		if rights == Write || rights == Delete {
			davConditions(r.Header, st)
			m.s.requireDAVToken(davPath, accepted)
			if f != nil {
				m.s.requireDAVToken(f.lockKey(), accepted)
			}
		}
		if next != nil {
			store.publish(tmp, next, original, locks, settings.FinderMetadata)
			return
		}
		require(f != nil || rights == Write, 404, "Not found")
		key, original = id, f
		switch rights {
		case Delete:
			m.s.deleteFinderFile(f)
		case Read:
			reader = store.open(f)
		}
	}
	m.withUser(r.Context(), true, func(u user) { checkTarget(u, nil) })
	if key == "" {
		return false
	}
	switch r.Method {
	case "PUT":
		select {
		case m.s.protocols.writers <- struct{}{}:
			defer func() { <-m.s.protocols.writers }()
		default:
			fail(503, "Too many active uploads")
		}
		// Stream to a private sibling outside Server.mu. Revalidate the
		// device, permissions, folder identity and locks before publishing.
		tmp = token() + ".pending"
		store := m.s.finderStore()
		file := checked(store.root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600))
		defer store.root.Remove(tmp)
		defer file.Close()
		body := m.s.limits(account.ID).up.admin.upload(w, r)
		defer body.up.streams.Add(-1)
		body.renewDeadline()
		defer body.control.SetReadDeadline(time.Time{})
		size, err := io.Copy(file, io.LimitReader(body, finderMaxSize+1))
		require(size <= finderMaxSize, 413, "Finder metadata too large")
		require(err == nil && (r.ContentLength < 0 || size == r.ContentLength), 400, "Incomplete upload")
		check(file.Sync())
		next := finderRecord(key, checked(file.Stat()))
		check(file.Close())
		m.withUser(r.Context(), true, func(u user) { checkTarget(u, next) })
		w.Header().Set("ETag", next.info.etag)
		if original == nil {
			w.WriteHeader(201)
		} else {
			w.WriteHeader(204)
		}
	case "DELETE":
		w.WriteHeader(204)
	case "PROPFIND":
		m.propfind(w, r, name, account.device.id, &view)
	default:
		defer reader.Close()
		down := m.s.limits(account.ID).down.admin.download(w, r)
		defer down.down.streams.Add(-1)
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("ETag", view.info.etag)
		http.ServeContent(down, r, view.info.name, view.info.mtime, reader)
	}
	return true
}
