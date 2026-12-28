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

// Check the immediate transport before issuing any Basic challenge.
// A forwarded client IP never establishes trust in the terminating proxy.
func (s *Server) basicTransport(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	peer := s.Config.peer(r)
	ip := net.ParseIP(peer)
	if strings.HasPrefix(s.Config.URL, "https://") {
		proto := r.Header.Values("X-Forwarded-Proto")
		if peer == "" || len(proto) != 1 || proto[0] != "https" {
			return false
		}
		return peer == "unix" || peer == s.Config.TrustedProxy || ip.IsLoopback() || ip.Equal(s.protocols.proxy)
	}
	u := url.URL{Host: r.Host}
	public, _ := url.Parse(s.Config.URL)
	return ip.IsLoopback() && loopback(u.Hostname()) && loopback(public.Hostname())
}

func davName(p string) string {
	if p == "/dav" {
		return "/"
	}
	require(strings.HasPrefix(p, "/dav/") && !strings.Contains(p, "//"), 400, "Invalid mount path")
	name := strings.TrimPrefix(p, "/dav")
	mountPath(name)
	return name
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
		etag := `"` + digest(stamp(st)) + `"`
		for _, tag := range strings.Split(tags, ",") {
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
	require(s.basicTransport(r), 403, "Use HTTPS for WebDAV")
	s.checkOrigin(r)
	user, secret, ok := r.BasicAuth()
	if !ok || user != "lunaris" || s.deviceUser(secret).ID == "" {
		w.Header().Set("WWW-Authenticate", `Basic realm="Lunaris"`)
		fail(401, "An app password is required")
	}
	w.Header().Set("DAV", "1")
	w.Header().Set("Allow", "OPTIONS, PROPFIND, HEAD, GET, PUT, MKCOL, COPY, MOVE, DELETE")
	name := davName(r.URL.Path)
	m := mount{s, secret}
	ctx := r.Context()
	require(r.Header.Get("If") == "", 412, "DAV lock conditions are unsupported")
	switch r.Method {
	case "OPTIONS":
		w.WriteHeader(200)
	case "PROPFIND":
		m.propfind(w, r, name)
	case "HEAD", "GET":
		reader := m.open(ctx, name)
		defer reader.file.Close()
		serve(w, r, reader.p, reader.info, io.NewSectionReader(davReader{reader}, 0, reader.info.Size()), false)
	case "PUT":
		require(r.Header.Get("Content-Range") == "", 400, "Partial PUT is unsupported")
		writer := m.newWriter(ctx, name, mountWriteOptions{create: true, truncate: true, size: r.ContentLength, headers: r.Header})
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
			dest, e := url.Parse(r.Header.Get("Destination"))
			require(e == nil && dest.User == nil && dest.Fragment == "" && dest.RawQuery == "" && (dest.Host == "" || strings.EqualFold(dest.Host, r.Host)), 400, "Choose a destination on this server")
			target = davName(dest.Path)
		}
		if r.Method == "MKCOL" {
			require(r.ContentLength == 0, 415, "Collection properties are unsupported")
		}
		if r.Method == "DELETE" || r.Method == "MOVE" {
			require(r.Header.Get("Depth") == "" || r.Header.Get("Depth") == "infinity", 400, "Full depth required")
		}
		op := map[string]string{"MKCOL": "mkdir", "DELETE": "delete", "MOVE": "move", "COPY": "copy"}[r.Method]
		m.mutate(ctx, op, name, target, r.Header)
		if op == "delete" {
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
	Text       string    `xml:",chardata"`
	Collection *struct{} `xml:"collection,omitempty"`
}
type davProps struct {
	Items []davProp `xml:",any"`
}
type davQuery struct {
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
	u := url.URL{Path: path.Join("/dav", name)}
	if info.IsDir() {
		u.Path += "/"
	}
	out := davResponse{Href: u.EscapedPath()}
	ok := davStatus{Status: "HTTP/1.1 200 OK"}
	missing := davStatus{Status: "HTTP/1.1 404 Not Found"}
	props := q.Include.Items
	if q.Prop != nil {
		props = q.Prop.Items
	} else {
		names := []string{"displayname", "getlastmodified", "resourcetype"}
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
			default:
				supported = false
			}
		} else {
			supported = false
		}
		if q.Names != nil {
			item.Text = ""
			item.Collection = nil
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

func (m mount) propfind(w http.ResponseWriter, r *http.Request, name string) {
	depth := r.Header.Get("Depth")
	require(depth == "" || depth == "1" || depth == "0", 403, "Use Depth 0 or 1")
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Now().Add(30 * time.Second))
	defer controller.SetReadDeadline(time.Time{})
	body, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	require(e == nil, 400, "Invalid property request")
	var q davQuery
	if len(bytes.TrimSpace(body)) != 0 {
		require(xml.Unmarshal(body, &q) == nil, 400, "Invalid property request")
		props := q.Include.Items
		if q.Prop != nil {
			props = q.Prop.Items
		}
		require(len(props) <= 64, 400, "Request up to 64 properties")
		for _, p := range props {
			require(len(p.XMLName.Space)+len(p.XMLName.Local) <= 512, 400, "Property name too long")
		}
	}
	select {
	case m.s.protocols.listings <- struct{}{}:
		defer func() { <-m.s.protocols.listings }()
	default:
		fail(503, "Too many active listings")
	}
	info, children := m.list(r.Context(), name, depth != "0")
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(207)
	enc := xml.NewEncoder(w)
	root := xml.StartElement{Name: xml.Name{Space: "DAV:", Local: "multistatus"}}
	if enc.EncodeToken(root) != nil || enc.Encode(q.response(name, info)) != nil {
		return
	}
	for _, child := range children {
		if enc.Encode(q.response(path.Join(name, child.Name()), child.(mountInfo))) != nil {
			return
		}
	}
	_ = enc.EncodeToken(root.End())
	_ = enc.Close()
}
