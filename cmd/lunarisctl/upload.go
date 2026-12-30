package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
)

type localEntry struct {
	name string
	info fs.FileInfo
}

type localTree struct {
	root    *os.Root
	dir     bool
	base    string
	entries []localEntry
}

func unchanged(a, b fs.FileInfo) bool {
	return os.SameFile(a, b) && a.Mode() == b.Mode() && a.Size() == b.Size() && a.ModTime() == b.ModTime()
}

func (c *client) openLocal(source string) (*localTree, error) {
	if source == "" {
		return nil, errors.New("provide a source path")
	}
	abs, err := filepath.Abs(source)
	if err != nil {
		return nil, err
	}
	st, err := os.Lstat(abs)
	if err != nil {
		return nil, err
	}
	tree := &localTree{dir: st.IsDir(), base: filepath.Base(abs)}
	dir := abs
	if !tree.dir {
		dir = filepath.Dir(abs)
	}
	tree.root, err = os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	add := func(name string, info fs.FileInfo) error {
		if !info.IsDir() && !info.Mode().IsRegular() {
			return fmt.Errorf("refusing symbolic link or special file %q", name)
		}
		if c.credential != nil && os.SameFile(info, c.credential) {
			return errors.New("refusing to upload the configured token file")
		}
		if info.Mode().IsRegular() && info.Size() > 8<<40 {
			return fmt.Errorf("%q exceeds the 8 TiB limit", name)
		}
		if name != "." {
			if err := remotePath(name); err != nil {
				return err
			}
		}
		tree.entries = append(tree.entries, localEntry{name, info})
		return nil
	}
	if tree.dir {
		err = fs.WalkDir(tree.root.FS(), ".", func(name string, de fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			info, err := de.Info()
			if err != nil {
				return err
			}
			if name == "." && !os.SameFile(st, info) {
				return errors.New("local directory changed")
			}
			return add(name, info)
		})
	} else {
		err = add(tree.base, st)
	}
	if err != nil {
		tree.root.Close()
		return nil, err
	}
	return tree, nil
}

func (e localEntry) open(root *os.Root) (*os.File, error) {
	f, err := root.OpenFile(e.name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || !unchanged(e.info, st) {
		f.Close()
		return nil, fmt.Errorf("local file changed: %q", e.name)
	}
	return f, nil
}

type manifest struct {
	Volume, Path, Policy string
	Size, Mtime, Chunk   int64
	Hashes               []string
}

func (m manifest) fingerprint() string {
	sum := sha256.New()
	fmt.Fprintf(sum, "%d:%d:", m.Size, m.Chunk)
	for _, s := range m.Hashes {
		io.WriteString(sum, s)
	}
	return hex.EncodeToString(sum.Sum(nil))
}

// Match the browser's chunk boundaries so a transfer may be resumed on either
// client. Hash with a bounded buffer independent of file size.
func hashReader(ctx context.Context, r io.Reader, size int64) (manifest, error) {
	const unit = 4096 << 20
	m := manifest{Size: size, Chunk: min(int64(32), max(int64(2), (size+unit-1)/unit)) << 20, Hashes: []string{}}
	buf := make([]byte, 256<<10)
	for offset := int64(0); offset < size; offset += m.Chunk {
		sum := sha256.New()
		for left := min(m.Chunk, size-offset); left > 0; {
			if err := ctx.Err(); err != nil {
				return m, err
			}
			b := buf[:min(left, int64(len(buf)))]
			if _, err := io.ReadFull(r, b); err != nil {
				return m, err
			}
			sum.Write(b)
			left -= int64(len(b))
		}
		m.Hashes = append(m.Hashes, hex.EncodeToString(sum.Sum(nil)))
	}
	return m, nil
}

func (e localEntry) fingerprint(ctx context.Context, root *os.Root) (string, error) {
	f, err := e.open(root)
	if err != nil {
		return "", err
	}
	defer f.Close()
	m, err := hashReader(ctx, f, e.info.Size())
	if err != nil {
		return "", err
	}
	if err := e.check(f); err != nil {
		return "", err
	}
	return m.fingerprint(), nil
}
func (e localEntry) check(f *os.File) error {
	st, err := f.Stat()
	if err != nil {
		return err
	}
	if !unchanged(e.info, st) {
		return fmt.Errorf("source changed during transfer: %q", e.name)
	}
	return nil
}

func (c *client) match(ctx context.Context, vid, folder, name string) error {
	tree, err := c.openLocal(name)
	if err != nil {
		return err
	}
	defer tree.root.Close()
	if tree.dir {
		return errors.New("match requires a file")
	}
	key, err := tree.entries[0].fingerprint(ctx, tree.root)
	if err != nil {
		return err
	}
	fmt.Fprintf(c.out, "Matches for %q\n", name)
	found := false
	err = c.list(ctx, vid, folder, url.Values{"match": {key}}, func(it item) error { found = true; return c.printItem(it) })
	if !found && err == nil {
		fmt.Fprintln(c.out, "No indexed match.")
	}
	return err
}

func (c *client) mkdir(ctx context.Context, vid, p string) error {
	if p == "" {
		return nil
	}
	err := c.api(ctx, "POST", "files", map[string]any{"volume": vid, "op": "mkdir", "paths": []string{p}}, nil)
	if status(err) == 409 {
		// A prior run may have created this folder. Check it really is a directory.
		var page struct{ Total *int }
		if probe := c.api(ctx, "GET", "files?"+url.Values{"volume": {vid}, "path": {p}, "dirs": {"1"}}.Encode(), nil, &page); probe == nil && page.Total != nil {
			return nil
		}
	}
	return err
}

func (c *client) put(ctx context.Context, vid, folder, source, policy string, chunks int) error {
	tree, err := c.openLocal(source)
	if err != nil {
		return err
	}
	defer tree.root.Close()
	if tree.dir {
		if tree.base == "/" {
			return errors.New("select a directory below the filesystem root")
		}
		if err := remotePath(tree.base); err != nil {
			return err
		}
		folder = path.Join(folder, tree.base)
	}
	for _, e := range tree.entries {
		dest := path.Join(folder, e.name)
		if err := remotePath(dest); err != nil {
			return err
		}
		if e.info.IsDir() {
			if err := c.mkdir(ctx, vid, dest); err != nil {
				return fmt.Errorf("create %q: %w", dest, err)
			}
			continue
		}
		if err := c.upload(ctx, tree.root, e, vid, dest, policy, chunks); err != nil {
			return fmt.Errorf("upload %q: %w", dest, err)
		}
	}
	return nil
}

type uploadStatus struct {
	ID, State, Target string
	Missing           []int
	Skipped           bool
}

func (c *client) upload(ctx context.Context, root *os.Root, e localEntry, vid, dest, policy string, chunks int) error {
	f, err := e.open(root)
	if err != nil {
		return err
	}
	defer f.Close()
	// Fetch the policy once per command. Pre-policy servers omitted it.
	if c.uploadRetries == nil {
		profile := struct{ UploadRetries int }{4}
		if err := c.api(ctx, "GET", "me", nil, &profile); err != nil {
			return err
		}
		if profile.UploadRetries < 0 || profile.UploadRetries > 10 {
			return errors.New("invalid upload retry limit")
		}
		c.uploadRetries = &profile.UploadRetries
	}
	fmt.Fprintf(c.stderr, "Checking %q (%d bytes)\n", dest, e.info.Size())
	m, err := hashReader(ctx, f, e.info.Size())
	if err != nil {
		return err
	}
	if err = e.check(f); err != nil {
		return err
	}
	m.Volume, m.Path, m.Policy, m.Mtime = vid, dest, policy, max(int64(0), e.info.ModTime().UnixMilli())
	var s uploadStatus
	budget := retryBudget{limit: *c.uploadRetries}
	var start [24]byte
	rand.Read(start[:])
	headers := http.Header{"X-Lunaris-Start": {hex.EncodeToString(start[:])}}
	if err = c.jsonRequest(ctx, "POST", "uploads?strict=1", m, &s, headers, &budget); err != nil {
		return err
	}
	id := s.ID
	attempts := make([]uint8, len(m.Hashes))
	for pass := 0; s.State != "done"; pass++ {
		if !validID(s.ID) || s.ID != id || s.State != "active" {
			return errors.New("unexpected upload status")
		}
		if pass > 0 {
			if err = budget.wait(ctx, errors.New("verification failed; re-run to resume")); err != nil {
				return err
			}
		}
		err = c.sendParts(ctx, f, m, s, chunks, pass == 0 || budget.used < budget.limit, attempts)
		if err != nil {
			return err
		}
		if err = e.check(f); err != nil {
			return err
		}
		s = uploadStatus{}
		if err = c.jsonRequest(ctx, "POST", "uploads/"+url.PathEscape(id)+"/finish", struct{}{}, &s, nil, &budget); err != nil {
			return err
		}
	}
	if remotePath(s.Target) != nil || s.Target == "" || s.ID != id || ((policy == "fail" || policy == "replace") && s.Target != dest) {
		return errors.New("unexpected final upload path or ID")
	}
	if s.Skipped {
		fmt.Fprintf(c.out, "Skipped %q\n", s.Target)
	} else {
		fmt.Fprintf(c.out, "Uploaded %q\n", s.Target)
	}
	return nil
}

func (c *client) sendParts(ctx context.Context, f *os.File, m manifest, s uploadStatus, chunks int, reuse bool, attempts []uint8) error {
	queue := make(chan int, len(s.Missing))
	missing := make([]bool, len(m.Hashes))
	for _, n := range s.Missing {
		if n < 0 || n >= len(m.Hashes) || missing[n] {
			return errors.New("invalid missing chunk list")
		}
		missing[n] = true
	}
	// Finish can materialize any repeated chunk from the first verified
	// occurrence. Send every missing offset on the final recovery attempt.
	seen := make(map[string]bool)
	for n, hash := range m.Hashes {
		if !missing[n] {
			seen[hash] = true
		}
	}
	for _, n := range s.Missing {
		if reuse && seen[m.Hashes[n]] {
			continue
		}
		seen[m.Hashes[n]] = true
		queue <- n
	}
	close(queue)
	fmt.Fprintf(c.stderr, "Sending %d of %d chunks for %q\n", len(queue), len(m.Hashes), m.Path)
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var wg sync.WaitGroup
	for range min(chunks, len(s.Missing)) {
		wg.Go(func() {
			for n := range queue {
				base := int64(n) * m.Chunk
				length := min(m.Chunk, m.Size-base)
				endpoint := "uploads/" + url.PathEscape(s.ID) + "/" + strconv.Itoa(n)
				// The missing list contains unique offsets, so each worker
				// owns its counter through all retries in this pass.
				budget := retryBudget{limit: *c.uploadRetries, used: int(attempts[n])}
				if budget.used > budget.limit {
					cancel(fmt.Errorf("chunk %d failed verification", n))
					return
				}
				err := budget.retry(ctx, true, func() error {
					attempts[n]++
					r, e := c.request(ctx, "PUT", endpoint, io.NewSectionReader(f, base, length), length, nil)
					if e != nil {
						return e
					}
					defer r.Body.Close()
					b, e := io.ReadAll(io.LimitReader(r.Body, 65))
					if e != nil {
						return e
					}
					if len(b) > 64 || strings.TrimSpace(string(b)) != "true" {
						return errors.New("server did not confirm chunk")
					}
					return nil
				})
				if err != nil {
					cancel(fmt.Errorf("chunk %d: %w", n, err))
					return
				}
			}
		})
	}
	wg.Wait()
	return context.Cause(ctx)
}
