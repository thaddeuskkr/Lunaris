package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

type client struct {
	origin, token string
	http          *http.Client
	out, stderr   io.Writer
	credential    os.FileInfo
	uploadRetries *int
}

func newClient(out, stderr io.Writer) (*client, error) {
	u, err := url.Parse(os.Getenv("LUNARIS_URL"))
	if err != nil || u.Hostname() == "" || u.User != nil || u.Opaque != "" || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return nil, errors.New("set LUNARIS_URL to the server origin without credentials, path, query or fragment")
	}
	loopback := net.ParseIP(u.Hostname()).IsLoopback() || strings.EqualFold(u.Hostname(), "localhost")
	if u.Scheme != "https" && !(u.Scheme == "http" && loopback) {
		return nil, errors.New("LUNARIS_URL requires HTTPS except on loopback")
	}
	token, file := os.Getenv("LUNARIS_TOKEN"), os.Getenv("LUNARIS_TOKEN_FILE")
	if (token == "") == (file == "") {
		return nil, errors.New("set exactly one of LUNARIS_TOKEN_FILE or LUNARIS_TOKEN")
	}
	var credential os.FileInfo
	if file != "" {
		f, e := os.OpenFile(file, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
		if e != nil {
			return nil, fmt.Errorf("open token file: %w", e)
		}
		defer f.Close()
		credential, e = f.Stat()
		if e != nil || !credential.Mode().IsRegular() || credential.Mode().Perm()&0077 != 0 || credential.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
			return nil, errors.New("use a private, regular token file owned by this user (mode 0600 or 0400)")
		}
		data, e := io.ReadAll(io.LimitReader(f, 4097))
		if e != nil || len(data) > 4096 {
			return nil, errors.New("unable to read token file or token too long")
		}
		token = strings.TrimSpace(string(data))
	}
	if len(token) == 0 || len(token) > 4096 || strings.IndexFunc(token, func(r rune) bool { return r < 33 || r > 126 }) >= 0 {
		return nil, errors.New("invalid app token")
	}
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.ResponseHeaderTimeout = 10 * time.Minute
	t.DisableCompression = true
	return &client{origin: u.Scheme + "://" + u.Host, token: token, out: out, stderr: stderr, credential: credential,
		http: &http.Client{Transport: t, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

var idPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

func validID(id string) bool { return idPattern.MatchString(id) }
func remotePath(p string) error {
	if p == "" {
		return nil
	}
	if len(p) <= 4096 && utf8.ValidString(p) && !strings.ContainsAny(p, "\\\x00\r\n") {
		for _, s := range strings.Split(p, "/") {
			if s == "" || s == "." || s == ".." || len(s) > 255 || strings.HasPrefix(strings.ToLower(s), ".lunaris") {
				return fmt.Errorf("invalid remote path %q", p)
			}
		}
		return nil
	}
	return fmt.Errorf("invalid remote path %q", p)
}

type responseError struct {
	code    int
	message string
}

func (e *responseError) Error() string { return fmt.Sprintf("HTTP %d: %s", e.code, e.message) }
func status(err error) int {
	var e *responseError
	if errors.As(err, &e) {
		return e.code
	}
	return 0
}

type retryBudget struct {
	limit, used int
}

func (b *retryBudget) wait(ctx context.Context, err error) error {
	if b.used >= b.limit {
		return err
	}
	delay := min(8*time.Second, (100*time.Millisecond)<<b.used)
	b.used++
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(delay):
		return nil
	}
}

func (b *retryBudget) retry(ctx context.Context, chunk bool, fn func() error) error {
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		err := fn()
		if err == nil {
			return nil
		}
		code := status(err)
		var netErr net.Error
		temporary := code == 408 || code == 429 && !strings.Contains(err.Error(), "Hourly upload limit reached") ||
			code >= 500 && code != 501 && code != 505 && code != 507 || chunk && code == 422
		if !(temporary || errors.As(err, &netErr) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF)) {
			return err
		}
		if err := b.wait(ctx, err); err != nil {
			return err
		}
	}
}

func (c *client) request(ctx context.Context, method, endpoint string, body io.Reader, size int64, headers http.Header) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.origin+"/api/v1/"+endpoint, body)
	if err != nil {
		return nil, err
	}
	req.Header = headers.Clone()
	if req.Header == nil {
		req.Header = make(http.Header)
	}
	req.Header.Set("X-Lunaris", "1")
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("User-Agent", "lunarisctl/1")
	if body != nil {
		req.ContentLength = size
		if method == "PUT" {
			req.Header.Set("Content-Type", "application/octet-stream")
		} else {
			req.Header.Set("Content-Type", "application/json")
		}
	}
	r, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	if r.StatusCode == http.StatusPartialContent && req.Header.Get("Range") == "" {
		r.Body.Close()
		return nil, errors.New("unexpected partial response")
	}
	if r.StatusCode == http.StatusOK || r.StatusCode == http.StatusPartialContent {
		return r, nil
	}
	defer r.Body.Close()
	var msg struct{ Error string }
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&msg) != nil || msg.Error == "" {
		msg.Error = http.StatusText(r.StatusCode)
	}
	if r.StatusCode == 401 {
		msg.Error = "check the app token and its expiration"
	}
	return nil, &responseError{r.StatusCode, fmt.Sprintf("%q", strings.ReplaceAll(msg.Error, c.token, "[redacted]"))}
}

func (c *client) api(ctx context.Context, method, endpoint string, payload, result any) error {
	var budget *retryBudget
	if method == "GET" {
		budget = &retryBudget{limit: 4}
	}
	return c.jsonRequest(ctx, method, endpoint, payload, result, nil, budget)
}

func (c *client) jsonRequest(ctx context.Context, method, endpoint string, payload, result any, headers http.Header, budget *retryBudget) error {
	var data []byte
	var err error
	if payload != nil {
		data, err = json.Marshal(payload)
		if err != nil {
			return err
		}
	}
	call := func() error {
		var body io.Reader
		if payload != nil {
			body = bytes.NewReader(data)
		}
		r, err := c.request(ctx, method, endpoint, body, int64(len(data)), headers)
		if err != nil {
			return err
		}
		defer r.Body.Close()
		const limit = 16 << 20
		b, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
		if err != nil {
			return err
		}
		if len(b) > limit {
			return errors.New("API response exceeds 16 MiB")
		}
		if result == nil {
			if string(bytes.TrimSpace(b)) != "true" {
				return errors.New("server did not confirm the operation")
			}
			return nil
		}
		return json.Unmarshal(b, result)
	}
	// Only retry requests whose result can be safely recovered.
	if budget != nil {
		return budget.retry(ctx, false, call)
	}
	return call()
}

func (c *client) drives(ctx context.Context) error {
	var profile struct {
		User    struct{ ID string }
		Volumes []struct {
			ID, Name string
			Rights   int
			Personal bool
		}
	}
	if err := c.api(ctx, "GET", "me", nil, &profile); err != nil {
		return err
	}
	if profile.User.ID == "" {
		return errors.New("not signed in; check the app token")
	}
	for _, v := range profile.Volumes {
		if !validID(v.ID) {
			return errors.New("server returned an invalid drive ID")
		}
		rights := ""
		for i, letter := range "lrwdsm" {
			if v.Rights&(1<<i) != 0 {
				rights += string(letter)
			}
		}
		fmt.Fprintf(c.out, "%s\t%s\t%q\n", v.ID, rights, v.Name)
	}
	return nil
}
func (c *client) indexStatus(ctx context.Context, vid string) error {
	var stat struct {
		Failed, Scanning, Processing bool
		Scanned, Hashed, Files       int64
	}
	if err := c.api(ctx, "GET", "index?volume="+url.QueryEscape(vid), nil, &stat); err != nil {
		return err
	}
	if stat.Failed || stat.Scanning || stat.Processing || stat.Scanned == 0 || stat.Hashed < stat.Files {
		fmt.Fprintln(c.stderr, "Index incomplete or refreshing. Results may be partial.")
	}
	return nil
}

type item struct {
	ID, Path, Version, Name, Duplicate string
	Size, Modified                     int64
	Dir                                bool
}

func (c *client) printItem(it item) error {
	kind := "file"
	if it.Dir {
		kind = "dir"
	}
	_, err := fmt.Fprintf(c.out, "%s\t%s\t%d\t%q", it.ID, kind, it.Size, it.Path)
	if it.Duplicate != "" {
		fmt.Fprintf(c.out, "\t%q", it.Duplicate)
	}
	fmt.Fprintln(c.out)
	return err
}

// Reject out-of-scope paths and interrupted pagination before trusting a tree
// as a complete source for a sync plan. Search result totals may drift while
// an index is refreshing, so they do not drive pagination.
func (c *client) list(ctx context.Context, vid, folder string, q url.Values, visit func(item) error) error {
	versions := q.Get("versions") == "1"
	direct := versions && q.Get("match") == ""
	q.Set("volume", vid)
	q.Set("path", folder)
	seen := map[string]bool{}
	total, count := -1, 0
	for {
		var page struct {
			Items  []item
			Cursor string
			Total  *int
		}
		if err := c.api(ctx, "GET", "files?"+q.Encode(), nil, &page); err != nil {
			return err
		}
		if page.Total == nil || *page.Total < 0 {
			return errors.New("invalid listing response")
		}
		if total < 0 {
			total = *page.Total
		}
		for _, it := range page.Items {
			if !validID(it.ID) || it.Path == "" || remotePath(it.Path) != nil || folder != "" && !strings.HasPrefix(it.Path, folder+"/") ||
				(versions && (it.Version == "" || direct && path.Join(folder, path.Base(it.Path)) != it.Path)) {
				return errors.New("invalid or unversioned item in remote listing")
			}
			if err := visit(it); err != nil {
				return err
			}
			count++
		}
		if direct && (*page.Total != total || count > total || page.Cursor == "" && count != total) {
			return errors.New("remote folder changed during sync; try again")
		}
		if page.Cursor == "" {
			return nil
		}
		if len(page.Items) == 0 || seen[page.Cursor] {
			return errors.New("inconsistent server pagination")
		}
		seen[page.Cursor] = true
		q.Set("cursor", page.Cursor)
	}
}
