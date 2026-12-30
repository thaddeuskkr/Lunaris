package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type checkpoint struct {
	ETag, SHA256 string
	Saved, Total int64
}

func (cp *checkpoint) write(dir *os.Root, f *os.File, sum hash.Hash) error {
	// Persist the prefix before its length. A crash may leave extra bytes,
	// which are discarded on the next attempt.
	if err := f.Sync(); err != nil {
		return err
	}
	cp.SHA256 = hex.EncodeToString(sum.Sum(nil))
	if err := dir.Remove("next"); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	tmp, err := dir.OpenFile("next", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer tmp.Close()
	if err = json.NewEncoder(tmp).Encode(cp); err != nil {
		return err
	}
	if err = tmp.Sync(); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	return dir.Rename("next", "state")
}

func (cp *checkpoint) load(ctx context.Context, dir *os.Root, f *os.File, sum hash.Hash) error {
	state, err := dir.OpenFile("state", os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, fs.ErrNotExist) {
		return f.Truncate(0)
	}
	if err != nil {
		return err
	}
	defer state.Close()
	st, err := state.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return errors.New("invalid download checkpoint")
	}
	data, err := io.ReadAll(io.LimitReader(state, 4097))
	if err != nil || len(data) > 4096 || json.Unmarshal(data, cp) != nil || cp.Saved < 0 || cp.Saved >= cp.Total || !strongETag(cp.ETag) {
		return errors.New("invalid download checkpoint; move its partial folder aside to restart")
	}
	buf := make([]byte, 256<<10)
	for n := cp.Saved; n > 0; {
		if err := ctx.Err(); err != nil {
			return err
		}
		b := buf[:min(n, int64(len(buf)))]
		if _, err := io.ReadFull(f, b); err != nil {
			return errors.New("cannot read previously saved download")
		}
		sum.Write(b)
		n -= int64(len(b))
	}
	if hex.EncodeToString(sum.Sum(nil)) != cp.SHA256 {
		return errors.New("partial file has changed; move its partial folder aside to restart")
	}
	return f.Truncate(cp.Saved)
}

func strongETag(tag string) bool {
	return len(tag) >= 2 && tag[0] == '"' && tag[len(tag)-1] == '"' && !strings.ContainsAny(tag[1:len(tag)-1], "\r\n\"")
}

func (c *client) download(ctx context.Context, id, destination string) error {
	name := filepath.Base(destination)
	if destination == "" || strings.HasSuffix(destination, "/") || name == "." || name == ".." || strings.HasPrefix(strings.ToLower(name), ".lunaris") {
		return errors.New("provide a destination filename")
	}
	parent, err := os.OpenRoot(filepath.Dir(destination))
	if err != nil {
		return err
	}
	defer parent.Close()
	if _, err = parent.Lstat(name); !errors.Is(err, fs.ErrNotExist) {
		return errors.New("destination exists or cannot be checked; choose a new filename")
	}
	key := sha256.Sum256([]byte(c.origin + "\x00" + id + "\x00" + name))
	part := fmt.Sprintf(".lunaris-get-%x", key[:16])
	if err := parent.Mkdir(part, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	st, err := parent.Lstat(part)
	if err != nil || !st.IsDir() || st.Mode().Perm()&0077 != 0 || st.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return errors.New("refusing unsafe download staging directory")
	}
	dir, err := parent.OpenRoot(part)
	if err != nil {
		return err
	}
	defer dir.Close()
	opened, err := dir.Lstat(".")
	if err != nil || !os.SameFile(st, opened) {
		return errors.New("staging directory changed")
	}
	f, err := dir.OpenFile("part", os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Sys().(*syscall.Stat_t).Nlink != 1 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return errors.New("refusing unsafe partial file")
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("cannot obtain exclusive lock on partial file")
	}
	var cp checkpoint
	sum := sha256.New()
	if err := cp.load(ctx, dir, f, sum); err != nil {
		return fmt.Errorf("%s: %w", part, err)
	}
	var modified time.Time
	budget := retryBudget{limit: 4}
	restart := false
	err = budget.retry(ctx, false, func() error {
		headers := http.Header{}
		if cp.Saved > 0 && !restart {
			headers.Set("Range", fmt.Sprintf("bytes=%d-", cp.Saved))
			headers.Set("If-Range", cp.ETag)
		}
		endpoint := "files/" + url.PathEscape(id)
		r, err := c.request(ctx, "GET", endpoint, nil, 0, headers)
		if status(err) == http.StatusRequestedRangeNotSatisfiable && headers.Get("Range") != "" {
			// Keep the checkpoint until the replacement response is validated.
			restart = true
			r, err = c.request(ctx, "GET", endpoint, nil, 0, nil)
		}
		if err != nil {
			return err
		}
		defer r.Body.Close()
		tag := r.Header.Get("ETag")
		if !strongETag(tag) || r.ContentLength < 0 || r.Header.Get("Content-Encoding") != "" {
			return errors.New("download requires a strong ETag and an unencoded file of known size")
		}
		if r.StatusCode == 206 {
			expected := fmt.Sprintf("bytes %d-%d/%d", cp.Saved, cp.Total-1, cp.Total)
			if cp.Saved <= 0 || tag != cp.ETag || r.ContentLength != cp.Total-cp.Saved || r.Header.Get("Content-Range") != expected {
				return errors.New("server returned an incompatible byte range")
			}
		} else {
			if r.Header.Get("Content-Range") != "" {
				return errors.New("unexpected partial response")
			}
			// 200 in response to If-Range means the file changed or the range
			// was ignored. Never append a full response to the old prefix.
			if err := dir.Remove("state"); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			if err := f.Truncate(0); err != nil {
				return err
			}
			if _, err := f.Seek(0, io.SeekStart); err != nil {
				return err
			}
			sum.Reset()
			cp = checkpoint{ETag: tag, Total: r.ContentLength}
			restart = false
		}
		modified, _ = http.ParseTime(r.Header.Get("Last-Modified"))
		fmt.Fprintf(c.stderr, "Receiving %q from byte %d of %d\n", destination, cp.Saved, cp.Total)
		writer := io.MultiWriter(f, sum)
		for cp.Saved < cp.Total {
			n, readErr := io.CopyN(writer, r.Body, min(int64(64<<20), cp.Total-cp.Saved))
			cp.Saved += n
			if cp.Saved < cp.Total && n > 0 {
				if err := cp.write(dir, f, sum); err != nil {
					return err
				}
			}
			if readErr != nil {
				return readErr
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if !modified.IsZero() {
		if err := dir.Chtimes("part", modified, modified); err != nil {
			return err
		}
	}
	final, err := parent.Lstat(part + "/part")
	if err != nil || !os.SameFile(info, final) || final.Size() != cp.Total {
		return errors.New("partial file changed during download")
	}
	if err = parent.Link(part+"/part", name); err != nil {
		return err
	}
	if d, e := parent.Open("."); e == nil {
		_ = d.Sync()
		d.Close()
	}
	_ = dir.Remove("part")
	_ = dir.Remove("state")
	_ = parent.Remove(part)
	fmt.Fprintf(c.out, "Downloaded %q (%d bytes, SHA-256 %x)\n", destination, cp.Total, sum.Sum(nil))
	return nil
}
