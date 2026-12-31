package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"sync/atomic"
	"syscall"
)

// These boundaries are part of the on-disk format. A single page of
// digests commits after syncing its data. Neither memory nor the number of
// SQLite transactions per GiB depends on the total size of the copy.
const (
	copyBlock = 8 << 20
	copyPage  = 8 * copyBlock
)

type resumableCopy struct {
	job      *work
	id, node string
	volume   string
	staged   atomic.Int64
	resuming bool
	buf      []byte
}

const changedStage = "Partial copy changed. Original kept."

func safePart(st fs.FileInfo) bool {
	return st.Mode().IsRegular() && linkCount(st) == 1
}

// Bind the old reservation to this exact selection, including the resolved
// Keep both name. The caller has already revalidated access and conflicts.
func (j *work) savedCopy(to volume, dst string, src fs.FileInfo, size, count int64) *resumableCopy {
	if j == nil {
		return nil
	}
	c := &resumableCopy{job: j}
	var source string
	var matches bool
	err := j.s.db.QueryRow(`SELECT c.id,c.node,c.source,
 (c.position=? AND u.uid=? AND u.vid=? AND u.path=? AND u.size=? AND r.files=? AND u.state='guest' AND u.policy='extract')
 FROM job_copies c JOIN uploads u ON u.id=c.id JOIN tree_reservations r ON r.id=c.id WHERE c.job=?`,
		j.done, j.uid, to.ID, dst, size, count, j.id).Scan(&c.id, &c.node, &source, &matches)
	if err == sql.ErrNoRows {
		if size == 0 {
			return nil
		}
		return c
	}
	check(err)
	require(matches && source == mediaIdentity(src), 409, "Source or destination changed. Review the selection again.")
	st, err := to.Root.Lstat(job{ID: c.id}.part())
	if errors.Is(err, fs.ErrNotExist) {
		// No durable data survived. Release only the reservation, then
		// use exclusive creation under a different random name.
		run(j.s.db, "DELETE FROM uploads WHERE id=?", c.id)
		return &resumableCopy{job: j}
	}
	check(err)
	require(inodeKey(st) == c.node && st.IsDir() == src.IsDir() && (st.IsDir() || safePart(st)), 409, changedStage)
	c.resuming = true
	return c
}

func (c *resumableCopy) register(src, part fs.FileInfo) {
	c.node = inodeKey(part)
	run(c.job.s.db, "INSERT INTO job_copies(id,job,position,source,node) VALUES(?,?,?,?,?)", c.id, c.job.id, c.job.done, mediaIdentity(src), c.node)
}

// An interrupted directory can contain completed siblings. Inspect the
// raw tree, including entries a normal listing would hide, before adopting
// anything. Never publish a stray name or follow a link into another path.
func (c *resumableCopy) inspectTree(ctx context.Context, from, to volume, src, dst, tmp string) int64 {
	dir := checked(to.Root.Open(tmp))
	defer dir.Close()
	var allocated int64
	for {
		check(ctx.Err())
		names, e := dir.Readdirnames(256)
		for _, name := range names {
			require(safeName(name), 409, changedStage)
			p := path.Join(tmp, name)
			st := checked(to.Root.Lstat(p))
			source, target := path.Join(src, name), path.Join(dst, name)
			original := from.inspect(source, false)
			require(to.permits(target, Write) && st.IsDir() == original.IsDir(), 409, changedStage)
			if st.IsDir() {
				allocated += c.inspectTree(ctx, from, to, source, target, p)
			} else {
				require(safePart(st) && st.Size() <= original.Size(), 409, changedStage)
				allocated += min(st.Size(), int64(st.Sys().(*syscall.Stat_t).Blocks)*512)
			}
		}
		if e == io.EOF {
			return allocated
		}
		check(e)
	}
}

// A file can be incomplete even when its length is correct. Neither a
// file length nor a saved offset is evidence of which bytes survived.
func (c *resumableCopy) fileID(suffix string, src, part fs.FileInfo) int64 {
	if src.Size() < copyBlock {
		return 0
	}
	var id int64
	var source, node string
	db := c.job.s.db
	if c.resuming {
		if scanOptional(db.QueryRow("SELECT id,source,node FROM copy_files WHERE stage=? AND suffix=?", c.id, suffix), &id, &source, &node) {
			require(source == mediaIdentity(src), 409, "Source file changed")
			require(node == inodeKey(part), 409, changedStage)
			return id
		}
	}
	id, err := run(db, "INSERT INTO copy_files(stage,suffix,source,node) VALUES(?,?,?,?)", c.id, suffix, mediaIdentity(src), inodeKey(part)).LastInsertId()
	check(err)
	return id
}

// Read one block at a time. Reuse committed blocks by checking the staged
// data alone. For a torn or unjournalled tail, compare with the source.
// A damaged block is repaired in place without discarding later good ones.
func (c *resumableCopy) transfer(ctx context.Context, src, out *os.File, suffix string, info, partial fs.FileInfo) {
	require(safePart(partial) && partial.Size() <= info.Size(), 409, changedStage)
	id := c.fileID(suffix, info, partial)
	if int64(len(c.buf)) < min(info.Size(), copyBlock) {
		c.buf = make([]byte, min(info.Size(), copyBlock))
	}
	j := c.job
	if partial.Size() > 0 && j.stats.Phase != "checking" {
		j.phase("checking")
	}
	for start := int64(0); start < info.Size(); start += copyPage {
		end := min(start+copyPage, info.Size())
		blocks := (end - start + copyBlock - 1) / copyBlock
		var saved, hashes []byte
		if c.resuming && id != 0 {
			if scanOptional(j.s.db.QueryRow("SELECT hashes FROM copy_hashes WHERE file=? AND page=?", id, start/copyPage), &saved) {
				require(len(saved) == int(blocks)*sha256.Size, 409, changedStage)
			}
		}
		if id != 0 && saved == nil {
			hashes = make([]byte, 0, blocks*sha256.Size)
		}
		dirty := false
		for pos := start; pos < end; pos += copyBlock {
			check(ctx.Err())
			buf := c.buf[:min(copyBlock, end-pos)]
			n := min(int64(len(buf)), max(0, partial.Size()-pos))
			if n == 0 && j.stats.Phase != "copying" {
				j.phase("copying")
			}
			var want []byte
			if saved != nil {
				offset := (pos - start) / copyBlock * sha256.Size
				want = saved[offset : offset+sha256.Size]
			}
			sum, reused := copyRange(ctx, src, out, buf, pos, n, want)
			dirty = dirty || reused < int64(len(buf))
			if hashes != nil {
				hashes = append(hashes, sum[:]...)
			}
			c.staged.Add(int64(len(buf)))
			j.stats.Reused += reused
			j.add(len(buf))
		}
		if dirty || saved == nil {
			check(out.Sync())
			if hashes != nil {
				run(j.s.db, "INSERT INTO copy_hashes(file,page,hashes) VALUES(?,?,?)", id, start/copyPage, hashes)
			}
		}
	}
}

// The returned count includes only bytes that survived verification in
// place. Use the source to fill a missing range, never to justify a changed
// checkpoint: the source bytes must still match any recorded digest.
func copyRange(ctx context.Context, src, out *os.File, buf []byte, pos, n int64, want []byte) ([sha256.Size]byte, int64) {
	var existing [sha256.Size]byte
	if n > 0 {
		_, err := out.ReadAt(buf[:n], pos)
		check(err)
		existing = sha256.Sum256(buf[:n])
		if n == int64(len(buf)) && bytes.Equal(existing[:], want) {
			return existing, n
		}
	}
	_, err := src.ReadAt(buf, pos)
	check(err)
	sum := sha256.Sum256(buf)
	require(want == nil || bytes.Equal(sum[:], want), 409, "Source file changed")
	if n == int64(len(buf)) {
		if sum == existing {
			return sum, n
		}
		n = 0
	} else if n > 0 && sha256.Sum256(buf[:n]) != existing {
		n = 0
	}
	check(ctx.Err())
	current, err := out.Stat()
	check(err)
	require(safePart(current), 409, changedStage)
	_, err = out.WriteAt(buf[n:], pos+n)
	check(err)
	return sum, n
}

// A failed revalidation or cancellation may leave a stage for the sweep.
// Never remove a different object now occupying the old reserved name.
func (s *Server) ownedStage(root *os.Root, j job) bool {
	if j.Policy != "extract" {
		return true
	}
	var node string
	if !scanOptional(s.db.QueryRow("SELECT node FROM job_copies WHERE id=?", j.ID), &node) {
		return true
	}
	st, err := root.Lstat(j.part())
	if errors.Is(err, fs.ErrNotExist) {
		return false
	}
	check(err)
	return inodeKey(st) == node && (st.IsDir() || safePart(st))
}
