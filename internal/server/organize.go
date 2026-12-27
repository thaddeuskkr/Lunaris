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
	st := from.inspect(src, false)
	require(to.inspect(dst, true) == nil, 409, "Destination exists")
	require(to.inspect(parent(dst), false).IsDir(), 400, "Select a destination folder")
	if st.IsDir() {
		from.required |= List
		require(from.permits(src, from.required), 403, "List permission required")
		from.checkTree(ctx, src, from.required, true)
		to.checkTree(ctx, dst, Write, false)
	}
	s.copyTree(ctx, u, from, to, src, dst, st, move, nil)
	s.emitEvent(to, u.ID, "copy", dst, "")
	if move {
		check(ctx.Err())
		s.mutateOne(ctx, u, from, "delete", src, "", false)
	}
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
			n, e := io.Copy(h, f)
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

// Aggregate the amount of storage reserved for this operation. File limits
// are per file. Upload admission counters apply to uploads only.
func (s *Server) copyLimits(ctx context.Context, u user, from, to volume, src string, st fs.FileInfo) {
	var size, count int64
	add := func(_ string, info fs.FileInfo) {
		if info.IsDir() {
			return
		}
		require(info.Size() >= to.rules.MinSize && (to.rules.MaxSize == 0 || info.Size() <= to.rules.MaxSize), 413, "File outside destination size limits")
		count++
		size += info.Size()
		require(size >= 0, 413, "Selection too large")
	}
	add(src, st)
	if st.IsDir() {
		from.walk(ctx, src, true, add)
	}
	s.admitTree(ctx, u, to, size, count, "")
}

// Copies and extraction validate sizes per file before reserving the full tree.
func (s *Server) admitTree(ctx context.Context, u user, to volume, size, count int64, except string) {
	to.rules.MaxSize, to.rules.HourBytes, to.rules.HourFiles = 0, 0, 0
	if to.rules.MaxFiles > 0 {
		require(count <= to.rules.MaxFiles, 413, "Drive file limit reached")
		if count == 0 {
			to.rules.MaxFiles = 0
		} else {
			to.rules.MaxFiles -= count - 1
		}
	}
	s.admitGrowth(ctx, u, to, size, except)
}

func (s *Server) copyTree(ctx context.Context, u user, from, to volume, src, dst string, st fs.FileInfo, move bool, replace *replacement) {
	s.copyLimits(ctx, u, from, to, src, st)
	defer s.invalidateUsage(to.ID)
	id := token()
	tmp := copyStage(id)
	run(s.db, "INSERT INTO copy_stages(id,vid) VALUES(?,?)", id, to.ID)
	defer s.dropCopyStage(to, id)
	copyOne := func(name string, info fs.FileInfo) {
		check(ctx.Err())
		suffix := strings.TrimPrefix(name, src)
		valid(dst + suffix)
		require(to.permits(dst+suffix, Write), 403, "Destination permission denied")
		target := tmp + suffix
		if info.IsDir() {
			check(to.Root.Mkdir(target, 0750))
			return
		}
		f, e := from.Root.Open(name)
		check(e)
		defer f.Close()
		actual, e := f.Stat()
		check(e)
		require(linkIdentity(actual) == linkIdentity(info), 409, "Source file changed")
		out, e := to.Root.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0640)
		check(e)
		defer out.Close()
		_, e = io.CopyN(out, progressReader{ctx, f}, info.Size())
		check(e)
		actual, e = f.Stat()
		check(e)
		require(linkIdentity(actual) == linkIdentity(info), 409, "Source file changed")
		check(to.Root.Chtimes(target, info.ModTime(), info.ModTime()))
		check(out.Sync())
		check(out.Close())
	}
	copyOne(src, st)
	if st.IsDir() {
		from.walk(ctx, src, true, copyOne)
	}
	if move {
		verifyMove(ctx, from, to, src, tmp)
	}
	staged, e := to.Root.Lstat(tmp)
	check(e)
	check(ctx.Err())
	if replace != nil {
		s.recordReplacement(to, replace, tmp, dst, staged, u.ID, false)
	}
	s.tx(func(t *sql.Tx) {
		// Any old record at the missing destination refers to a different item.
		run(t, "DELETE FROM files WHERE vid=? AND (path=? OR instr(path,?||'/')=1)", to.ID, dst, dst)
		if !to.Personal {
			if st.IsDir() {
				to.unrestricted().walk(ctx, tmp, true, func(name string, info fs.FileInfo) {
					if !info.IsDir() {
						attribute(t, to.ID, dst+strings.TrimPrefix(name, tmp), u.ID, info.Size())
					}
				})
			} else {
				attribute(t, to.ID, dst, u.ID, st.Size())
			}
		}
		publishEntry(t, to, tmp, dst, replace)
	})
	if move {
		dir, e := to.Root.Open(path.Dir(dst))
		check(e)
		defer dir.Close()
		check(dir.Sync())
		require(os.SameFile(staged, to.inspect(dst, false)) && stamp(st) == stamp(from.inspect(src, false)), 409, "Item changed. Original kept.")
	}
}
