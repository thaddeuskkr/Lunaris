package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"syscall"
)

// Confine parent traversal through os.Root. Only basenames reach renameat.
// A concurrent creator must never get overwritten by a long-running copy.
func renameNew(v volume, src, dst string) {
	from, e := v.Root.Open(path.Dir(src))
	check(e)
	defer from.Close()
	to, e := v.Root.Open(path.Dir(dst))
	check(e)
	defer to.Close()
	e = exclusiveRename(int(from.Fd()), path.Base(src), int(to.Fd()), path.Base(dst))
	require(!errors.Is(e, fs.ErrExist), 409, "Destination exists")
	check(e)
	_ = to.Sync()
}

func (s *Server) crossDrive(ctx context.Context, u user, from, to volume, src, dst string, move bool) {
	s.guardPaths(ctx, from, src)
	s.guardPaths(ctx, to, dst)
	st := from.inspect(src, false)
	if move {
		s.guardDAV(from, src, st.IsDir())
	}
	require(to.inspect(dst, true) == nil, 409, "Destination exists")
	require(to.inspect(parent(dst), false).IsDir(), 400, "Select a destination folder")
	if st.IsDir() {
		from.required |= List
		require(from.permits(src, from.required), 403, "List permission required")
		from.checkSourceTree(ctx, src)
		to.checkTree(ctx, dst, Write, false)
	}
	s.transferTree(ctx, u, from, to, src, dst, st, move, nil)
}

// For moves verify the complete tree. A normal browse walk can skip aliases,
// special files and reserved names, which must never be silently deleted.
func verifyMove(ctx context.Context, from, to volume, src, dst string) {
	check(ctx.Err())
	st := from.inspect(src, false)
	// dst is still a reserved staging name here. All its real destination
	// paths have been validated during the copy.
	copied, e := to.Root.Lstat(dst)
	check(e)
	require(st.IsDir() == copied.IsDir(), 409, "Copy changed. Original kept.")
	if st.IsDir() {
		dir, e := from.Root.Open(src)
		check(e)
		defer dir.Close()
		for {
			names, e := dir.Readdirnames(128)
			for _, name := range names {
				require(safeName(name), 409, "Folder contains an unsupported entry. Original kept.")
				verifyMove(ctx, from, to, path.Join(src, name), path.Join(dst, name))
			}
			if e == io.EOF {
				break
			}
			check(e)
		}
		dirTarget, e := to.Root.Open(dst)
		check(e)
		defer dirTarget.Close()
		check(dirTarget.Sync())
	} else {
		require(st.Size() == copied.Size(), 409, "Copy incomplete. Original kept.")
		fingerprint := func(v volume, p string, info fs.FileInfo) string {
			f, e := v.Root.Open(p)
			check(e)
			defer f.Close()
			actual, e := f.Stat()
			check(e)
			require(linkIdentity(actual) == linkIdentity(info), 409, "File changed. Original kept.")
			h := sha256.New()
			n, e := io.Copy(h, progressReader{ctx, f})
			check(e)
			require(n == info.Size(), 409, "File changed. Original kept.")
			return string(h.Sum(nil))
		}
		require(fingerprint(from, src, st) == fingerprint(to, dst, copied), 409, "Copy verification failed. Original kept.")
	}
	after, e := to.Root.Lstat(dst)
	check(e)
	require(stamp(after) == stamp(copied) && stamp(from.inspect(src, false)) == stamp(st), 409, "File changed. Original kept.")
}

// Copies and extraction validate sizes per file before reserving the full tree.
func (s *Server) admitTree(ctx context.Context, u user, to volume, n treeSize, except string, allocated int64) {
	count := n.files - n.credit.files
	to.rules.MaxSize, to.rules.HourBytes, to.rules.HourFiles = 0, 0, 0
	if to.rules.MaxFiles > 0 {
		require(count <= to.rules.MaxFiles, 413, "Drive file limit reached")
		if count == 0 {
			to.rules.MaxFiles = 0
		} else {
			to.rules.MaxFiles -= count - 1
		}
	}
	s.admitAllocated(ctx, u, to, n.bytes, except, allocated, n.credit)
}

func (s *Server) transferTree(ctx context.Context, u user, from, to volume, src, dst string, st fs.FileInfo, move bool, replace *replacement) {
	j := fileWork(ctx)
	var n treeSize
	measure := func() { n = s.measureTree(ctx, u, from, to, src, dst, st, move, replace) }
	if j != nil && st.IsDir() {
		j.stage(ctx, measure)
		if move {
			// A volume quota can change independently of its drive rules.
			actor := j.owner()
			actor.home = u.home
			to = s.access(actor, to.ID, to.required)
		}
	} else {
		measure()
	}
	c := j.savedCopy(to, dst, st, n.bytes, n.files)
	// Retention needs a separate original. Do not carry hard links across
	// drive boundaries, or discard a verified checkpoint after a restart.
	if move && from.Retention == 0 && !n.linked && (c == nil || !c.resuming) &&
		s.renameAcross(ctx, u, from, to, src, dst, st, n, replace) {
		if j != nil && len(j.plan.Operation.Paths) > 1 {
			j.stats.Work = max(j.stats.Processed, j.stats.Work-3*n.bytes)
		}
		s.emitEvent(to, u.ID, "copy", dst, "")
		s.emitEvent(from, u.ID, "delete", src, "")
		return
	}
	s.stageTree(ctx, u, from, to, src, dst, st, move, replace, n, c)
	if from.ID == to.ID && replace == nil {
		s.emitEvent(to, u.ID, "copy", src, dst)
		return
	}
	s.emitEvent(to, u.ID, "copy", dst, "")
	if move {
		check(ctx.Err())
		if j != nil && st.IsDir() && from.Retention == 0 && n.credit.account > 0 {
			// The destination is charged now. Recursive removal releases mu,
			// so concurrent admissions must ignore the original subtree.
			source := moveSource{u.ID, from.ID, src}
			s.retiring.Store(source, struct{}{})
			defer func() {
				s.retiring.Delete(source)
				s.invalidateUsage(from.ID)
			}()
		}
		s.mutateOne(ctx, u, from, "delete", src, "", false)
	}
}

func (s *Server) stageTree(ctx context.Context, u user, from, to volume, src, dst string, st fs.FileInfo, move bool, replace *replacement, n treeSize, c *resumableCopy) {
	j := fileWork(ctx)
	size, count := n.bytes, n.files
	if j != nil && len(j.plan.Operation.Paths) == 1 {
		j.stats.Size, j.stats.Work = size, size
		j.stats.SingleFile = !st.IsDir()
		if move {
			j.stats.Work *= 3
		}
	}
	resume := c != nil && c.resuming
	var except string
	allocated := int64(-1)
	if resume {
		except = c.id
		if st.IsDir() {
			j.phase("checking")
			j.stage(ctx, func() { allocated = c.inspectTree(ctx, from, to, src, dst, job{ID: c.id}.part()) })
		}
	}
	s.admitTree(ctx, u, to, n, except, allocated)
	defer s.invalidateUsage(to.ID)
	id := token()
	tmp := copyStage(id)
	created := false
	if j == nil {
		run(s.db, "INSERT INTO copy_stages(id,vid) VALUES(?,?)", id, to.ID)
		defer s.dropCopyStage(to, id)
	} else {
		var reservation job
		if resume {
			id = c.id
			reservation = job{ID: id, Policy: "extract"}
			created = true
			if move {
				n.credit.store(s.db, id)
			}
		} else {
			reservation = s.reserveTransfer(id, u, to, dst, n)
			if c != nil {
				c.id = id
			}
		}
		tmp = reservation.part()
		defer func() {
			if created && c != nil && c.node != "" && !j.publishing && s.tasks.ctx.Err() != nil {
				// A shutdown preserves the job-owned stage. A simultaneous
				// user cancellation is durable and releases it on recovery.
				return
			}
			// A failed folder copy can leave a large hidden tree to remove.
			// Its reservation and path claims remain live during cleanup.
			if created {
				j.unlocked(func() { s.cleanupTransient(to.Root, reservation, true) })
			} else {
				s.cleanupTransient(to.Root, reservation, false)
			}
		}()
	}
	var stagedVersion string
	stageCopy := func() {
		if j != nil && !resume {
			j.phase("copying")
		}
		var copied, files int64
		copyOne := func(name string, info fs.FileInfo) {
			check(ctx.Err())
			suffix := strings.TrimPrefix(name, src)
			valid(dst + suffix)
			require(to.permits(dst+suffix, Write), 403, "Destination permission denied")
			target := tmp + suffix
			var previous fs.FileInfo
			if resume {
				prev, err := to.Root.Lstat(target)
				if !errors.Is(err, fs.ErrNotExist) {
					check(err)
					require(prev.IsDir() == info.IsDir() && (prev.IsDir() || safePart(prev)), 409, changedStage)
					previous = prev
				}
			}
			if info.IsDir() {
				if previous != nil {
					return
				}
				check(to.Root.Mkdir(target, 0750))
				created = true
				if c != nil && suffix == "" {
					root, err := to.Root.Lstat(target)
					check(err)
					c.register(st, root)
				}
				return
			}
			require(info.Size() <= size-copied && files < count && info.Size() >= to.rules.MinSize && (to.rules.MaxSize == 0 || info.Size() <= to.rules.MaxSize), 409, "Source file changed")
			copied += info.Size()
			files++
			flags := os.O_CREATE | os.O_EXCL | os.O_WRONLY
			if previous != nil {
				flags = os.O_RDWR | syscall.O_NOFOLLOW | syscall.O_NONBLOCK
			}
			out, err := to.Root.OpenFile(target, flags, 0640)
			check(err)
			created = true
			defer out.Close()
			stageCopyFile(ctx, from, to, name, target, suffix, info, previous, out, c)
		}
		copyOne(src, st)
		if st.IsDir() {
			from.walk(ctx, src, true, copyOne)
		}
		require(files == count && copied == size, 409, "Source file changed")
		if move {
			if j != nil {
				j.phase("verifying")
			}
			verifyMove(ctx, from, to, src, tmp)
		}
		if c != nil {
			part, err := to.Root.Lstat(tmp)
			check(err)
			stagedVersion = mediaIdentity(part)
		}
	}
	if j == nil {
		stageCopy()
	} else {
		if c != nil {
			if s.staging == nil {
				s.staging = make(map[string]*resumableCopy)
			}
			c.volume = to.ID
			s.staging[id] = c
			defer delete(s.staging, id)
		}
		j.stage(ctx, stageCopy)
		j.phase("finalizing")
		// The recheck enforces the exact same grants, access and drive rules.
		// Limits (including the account limit and drive quota) may have changed.
		actor := j.owner()
		actor.home = u.home
		target := s.access(actor, to.ID, Write)
		s.admitTree(ctx, actor, target, n, id, n.bytes)
	}
	staged, e := to.Root.Lstat(tmp)
	check(e)
	if c != nil {
		require(mediaIdentity(staged) == stagedVersion && inodeKey(staged) == c.node && (staged.IsDir() || safePart(staged) && staged.Size() == st.Size()), 409, changedStage)
		require(mediaIdentity(from.inspect(src, false)) == mediaIdentity(st), 409, "Source file changed")
	}
	check(ctx.Err())
	j.beginPublish(ctx)
	if replace != nil {
		recordReplacement(s.db, to, replace, tmp, dst, staged, u.ID, false)
	}
	s.tx(func(t *sql.Tx) {
		recordDestination(ctx, t, to, dst, u.ID, to, tmp, st)
		publishEntry(t, to, tmp, dst, replace)
	})
	created = false
	if move {
		dir, e := to.Root.Open(path.Dir(dst))
		check(e)
		defer dir.Close()
		check(dir.Sync())
		if j != nil {
			j.published = stamp(staged)
		}
		require(os.SameFile(staged, to.inspect(dst, false)) && stamp(st) == stamp(from.inspect(src, false)), 409, "Item changed. Original kept.")
	}
}

// Copy into an exclusively created file or a validated member of a saved tree.
func stageCopyFile(ctx context.Context, from, to volume, name, target, suffix string, info, previous fs.FileInfo, out *os.File, c *resumableCopy) {
	f, e := from.Root.Open(name)
	check(e)
	defer f.Close()
	actual, e := f.Stat()
	check(e)
	require(mediaIdentity(actual) == mediaIdentity(info), 409, "Source file changed")
	if c != nil && (suffix == "" || previous != nil || info.Size() >= copyBlock) {
		part, err := out.Stat()
		check(err)
		if previous != nil {
			require(os.SameFile(previous, part) && (suffix != "" || inodeKey(part) == c.node), 409, changedStage)
		} else if suffix == "" {
			c.register(info, part)
		}
		c.transfer(ctx, f, out, suffix, info, part)
	} else {
		if j := fileWork(ctx); j != nil && j.stats.Phase != "copying" {
			j.phase("copying")
		}
		_, e = io.CopyN(out, progressReader{ctx, f}, info.Size())
		check(e)
		if c != nil {
			c.staged.Add(info.Size())
		}
	}
	actual, e = f.Stat()
	check(e)
	require(mediaIdentity(actual) == mediaIdentity(info), 409, "Source file changed")
	final, err := out.Stat()
	check(err)
	current, err := to.Root.Lstat(target)
	check(err)
	require(os.SameFile(final, current) && safePart(final) && final.Size() == info.Size(), 409, changedStage)
	if !final.ModTime().Equal(info.ModTime()) {
		check(to.Root.Chtimes(target, info.ModTime(), info.ModTime()))
	}
	check(out.Sync())
	check(out.Close())
}

// Local trees share extraction's crash-safe, hidden staging area. Reserve
// the actual number of files, without counting local I/O as network uploads.
func (s *Server) reserveTree(id string, u user, v volume, dst string, size, count int64) job {
	return s.reserveTransfer(id, u, v, dst, treeSize{bytes: size, files: count})
}

func (s *Server) reserveTransfer(id string, u user, v volume, dst string, n treeSize) job {
	s.tx(func(t *sql.Tx) {
		run(t, "INSERT INTO uploads(id,uid,vid,path,size,mtime,chunk,policy,ttl,state,created) VALUES(?,?,?,?,?,0,1048576,'extract',0,'guest',?)", id, u.ID, v.ID, dst, n.bytes, now())
		run(t, "INSERT INTO tree_reservations(id,files) VALUES(?,?)", id, n.files)
		if n.credit != (moveCredit{}) {
			n.credit.store(t, id)
		}
		run(t, "DELETE FROM admissions WHERE id=?", id)
	})
	return job{ID: id, Policy: "extract"}
}
