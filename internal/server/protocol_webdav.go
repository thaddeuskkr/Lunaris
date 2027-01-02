package server

import (
	"bytes"
	"encoding/xml"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
)

func loopback(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

func davName(p string) string {
	require(!strings.Contains(p, "//"), 400, "Invalid mount path")
	mountPath(p)
	return p
}

// Check file destinations only. Existing files can still be read, moved
// away or deleted, and Finder's ._ sidecars may contain resource forks.
func (s *Server) checkDAVFileWrite(p string) {
	if s.settings.Load().WebDAVBlockDSStore && strings.EqualFold(path.Base(p), ".DS_Store") {
		fail(403, "WebDAV writes to .DS_Store are disabled")
	}
}

func davETag(st fs.FileInfo) string {
	if info, ok := st.(mountInfo); ok {
		return info.etag
	}
	return `"` + digest(stamp(st)) + `"`
}

func davConditions(h http.Header, st fs.FileInfo) {
	if h == nil {
		return
	}
	match := func(tags string, weak bool) bool {
		if st == nil {
			return false
		}
		if tags == "*" {
			return true
		}
		etag := davETag(st)
		for tag := range strings.SplitSeq(tags, ",") {
			tag = strings.TrimSpace(tag)
			if weak {
				tag = strings.TrimPrefix(tag, "W/")
			}
			if tag == etag {
				return true
			}
		}
		return false
	}
	if tags := h.Get("If-Match"); tags != "" {
		require(match(tags, false), 412, "File changed")
	} else if t, e := http.ParseTime(h.Get("If-Unmodified-Since")); e == nil && st != nil {
		require(st.ModTime().Unix() <= t.Unix(), 412, "File changed")
	}
	if tags := h.Get("If-None-Match"); tags != "" {
		require(!match(tags, true), 412, "File exists")
	}
}

func (s *Server) serveDAV(w http.ResponseWriter, r *http.Request) {
	s.checkOrigin(r)
	username, secret, ok := r.BasicAuth()
	var account user
	if ok && username == "lunaris" {
		account = s.deviceUser(secret)
	}
	if account.ID == "" {
		w.Header().Set("WWW-Authenticate", `Basic realm="Lunaris"`)
		fail(401, "An app password is required")
	}
	if account.device.readonly {
		w.Header().Set("DAV", "1")
		w.Header().Set("Allow", "OPTIONS, PROPFIND, HEAD, GET")
	} else {
		w.Header().Set("DAV", "1, 2")
		w.Header().Set("Allow", "OPTIONS, PROPFIND, HEAD, GET, PUT, MKCOL, COPY, MOVE, DELETE, LOCK, UNLOCK")
	}
	name := davName(r.URL.Path)
	d := parseDAVRequest(r, name)
	// A capability probe must not reveal a drive outside this password's scope.
	if r.Method == "OPTIONS" && len(d.lists) == 0 {
		w.WriteHeader(200)
		return
	}
	m := mount{s, secret}
	ctx := r.Context()
	if s.finderRoot(r) {
		m.serveFinderRoot(w, r, d, account)
		return
	}
	drives := s.davPaths(account.ID)
	name = drives.resolve(name)
	for i := range d.lists {
		d.lists[i].name = drives.resolve(d.lists[i].name)
	}
	if s.finderMetadata(r, name) && m.serveFinderMetadata(w, r, name, d, account) {
		return
	}
	if len(d.lists) > 0 && (r.Method == "GET" || r.Method == "HEAD" || r.Method == "PROPFIND" || r.Method == "OPTIONS") {
		vid, p := mountPath(name)
		m.withUser(ctx, true, func(u user) {
			v := m.access(u, vid, p, List)
			d.evaluate(s.activeDAVLocks(), u, v, p, v.inspect(p, true))
		})
	}
	switch r.Method {
	case "OPTIONS":
		w.WriteHeader(200)
	case "LOCK", "UNLOCK":
		m.lockDAV(w, r, name, d)
	case "PROPFIND":
		m.propfind(w, r, name, account.device.id, nil)
	case "HEAD", "GET":
		reader := m.open(ctx, name)
		defer reader.file.Close()
		serve(w, r, reader.p, reader.info, io.NewSectionReader(davReader{reader}, 0, reader.info.Size()), false)
	case "PUT":
		require(r.Header.Get("Content-Range") == "", 400, "Partial PUT is unsupported")
		writer := m.newWriter(ctx, name, mountWriteOptions{create: true, truncate: true, size: r.ContentLength, dav: d})
		defer writer.cleanup()
		controller := http.NewResponseController(w)
		defer controller.SetReadDeadline(time.Time{})
		buf := make([]byte, 256<<10)
		for {
			_ = controller.SetReadDeadline(time.Now().Add(2 * time.Minute))
			n, e := r.Body.Read(buf)
			if n > 0 {
				_, err := writer.Write(buf[:n])
				check(err)
			}
			if e == io.EOF {
				break
			}
			require(e == nil, 400, "Incomplete upload")
		}
		st := writer.publish()
		w.Header().Set("ETag", `"`+digest(stamp(st))+`"`)
		if writer.original == "" {
			w.WriteHeader(201)
		} else {
			w.WriteHeader(204)
		}
	case "MKCOL", "DELETE", "MOVE", "COPY":
		target := ""
		if r.Method == "MOVE" || r.Method == "COPY" {
			require(len(r.Header.Values("Destination")) == 1, 400, "Supply one destination")
			target = drives.resolve(davResource(r, r.Header.Get("Destination")))
		}
		if r.Method == "MKCOL" {
			require(r.ContentLength == 0, 415, "Collection properties are unsupported")
		}
		if r.Method == "DELETE" || r.Method == "MOVE" {
			require(r.Header.Get("Depth") == "" || r.Header.Get("Depth") == "infinity", 400, "Full depth required")
		}
		op := map[string]string{"MKCOL": "mkdir", "DELETE": "delete", "MOVE": "move", "COPY": "copy"}[r.Method]
		if m.mutate(ctx, op, name, target, d) || op == "delete" {
			w.WriteHeader(204)
		} else {
			w.WriteHeader(201)
		}
	default:
		fail(405, "WebDAV operation unavailable")
	}
}

// Abort a streaming response on loss of access. Never append an API error
// document to a partly transferred file.
type davReader struct{ *mountReader }

func (r davReader) ReadAt(p []byte, off int64) (n int, err error) {
	defer func() {
		if recover() != nil {
			err = io.ErrUnexpectedEOF
		}
	}()
	return r.readAt(p, off)
}

type davProp struct {
	XMLName    xml.Name
	Text       string         `xml:",chardata"`
	Collection *struct{}      `xml:"collection,omitempty"`
	Entry      *davLockEntry  `xml:"lockentry,omitempty"`
	Discovery  *davActiveLock `xml:"activelock,omitempty"`
}
type davProps struct {
	Items []davProp `xml:",any"`
}
type davQuery struct {
	locks   davLocks
	device  string
	vid     string
	XMLName xml.Name  `xml:"DAV: propfind"`
	All     *struct{} `xml:"DAV: allprop"`
	Names   *struct{} `xml:"DAV: propname"`
	Prop    *davProps `xml:"DAV: prop"`
	Include davProps  `xml:"DAV: include"`
}
type davStatus struct {
	Props  davProps `xml:"prop"`
	Status string   `xml:"status"`
}
type davResponse struct {
	XMLName  xml.Name    `xml:"response"`
	Href     string      `xml:"href"`
	Statuses []davStatus `xml:"propstat"`
}

func (q davQuery) response(name string, info mountInfo) davResponse {
	u := url.URL{Path: path.Clean(name)}
	if info.IsDir() && u.Path != "/" {
		u.Path += "/"
	}
	out := davResponse{Href: u.EscapedPath()}
	ok := davStatus{Status: "HTTP/1.1 200 OK"}
	missing := davStatus{Status: "HTTP/1.1 404 Not Found"}
	props := q.Include.Items
	if q.Prop != nil {
		props = q.Prop.Items
	} else {
		names := []string{"displayname", "getlastmodified", "resourcetype", "supportedlock", "lockdiscovery"}
		if !info.IsDir() {
			names = append(names, "getcontentlength", "getcontenttype", "getetag")
		}
		for _, local := range names {
			props = append(props, davProp{XMLName: xml.Name{Space: "DAV:", Local: local}})
		}
	}
	for _, p := range props {
		item := davProp{XMLName: p.XMLName}
		supported := true
		if item.XMLName.Space == "DAV:" {
			item.XMLName.Space = ""
			switch item.XMLName.Local {
			case "displayname":
				item.Text = info.Name()
			case "getlastmodified":
				item.Text = info.ModTime().UTC().Format(http.TimeFormat)
			case "getcontentlength":
				item.Text = strconv.FormatInt(info.Size(), 10)
			case "getcontenttype":
				if info.IsDir() {
					item.Text = "httpd/unix-directory"
				} else {
					item.Text = "application/octet-stream"
				}
			case "getetag":
				item.Text = info.etag
				supported = item.Text != ""
			case "resourcetype":
				if info.IsDir() {
					item.Collection = &struct{}{}
				}
			case "supportedlock":
				if !info.IsDir() && info.Mode()&0200 != 0 {
					item.Entry = &davLockEntry{}
				}
			case "lockdiscovery":
				if !info.IsDir() && len(q.locks) != 0 {
					drive, p := mountPath(name)
					if l, ok := q.locks[davKey(q.vid, p)]; ok {
						item.Discovery = l.active(q.device, time.Until(l.until), drive)
					}
				}
			default:
				supported = false
			}
		} else {
			supported = false
		}
		if q.Names != nil {
			item = davProp{XMLName: item.XMLName}
		}
		if supported {
			ok.Props.Items = append(ok.Props.Items, item)
		} else {
			missing.Props.Items = append(missing.Props.Items, item)
		}
	}
	if len(ok.Props.Items) > 0 || len(missing.Props.Items) == 0 {
		out.Statuses = append(out.Statuses, ok)
	}
	if len(missing.Props.Items) > 0 {
		out.Statuses = append(out.Statuses, missing)
	}
	return out
}

func davXMLBody(w http.ResponseWriter, r *http.Request) []byte {
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Now().Add(30 * time.Second))
	defer controller.SetReadDeadline(time.Time{})
	body, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	require(e == nil, 400, "Invalid WebDAV request body")
	return body
}

func (m mount) propfind(w http.ResponseWriter, r *http.Request, name, device string, view *finderView) {
	depth := r.Header.Get("Depth")
	require(depth == "" || depth == "1" || depth == "0", 403, "Use Depth 0 or 1")
	body := davXMLBody(w, r)
	q := davQuery{device: device}
	discover := true
	if len(bytes.TrimSpace(body)) != 0 {
		require(xml.Unmarshal(body, &q) == nil, 400, "Invalid property request")
		props := q.Include.Items
		if q.Prop != nil {
			props = q.Prop.Items
			discover = false
		}
		require(len(props) <= 64, 400, "Request up to 64 properties")
		for _, p := range props {
			require(len(p.XMLName.Space)+len(p.XMLName.Local) <= 512, 400, "Property name too long")
			if p.XMLName == (xml.Name{Space: "DAV:", Local: "lockdiscovery"}) {
				discover = true
			}
		}
	}
	select {
	case m.s.protocols.listings <- struct{}{}:
		defer func() { <-m.s.protocols.listings }()
	default:
		fail(503, "Too many active listings")
	}
	var info mountInfo
	var children []fs.FileInfo
	if view != nil {
		info, q.locks = view.info, view.locks
	} else {
		info, children = m.list(r.Context(), name, depth != "0")
	}
	q.vid = info.driveID
	if view == nil && discover && q.Names == nil && (!info.IsDir() || len(children) > 0) {
		q.locks = m.s.listDAVLocks(name, info.IsDir())
	}
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(207)
	enc := xml.NewEncoder(w)
	root := xml.StartElement{Name: xml.Name{Space: "DAV:", Local: "multistatus"}}
	if enc.EncodeToken(root) != nil || enc.Encode(q.response(r.URL.Path, info)) != nil {
		return
	}
	for _, child := range children {
		if enc.Encode(q.response(path.Join(r.URL.Path, child.Name()), child.(mountInfo))) != nil {
			return
		}
	}
	_ = enc.EncodeToken(root.End())
	_ = enc.Close()
}
