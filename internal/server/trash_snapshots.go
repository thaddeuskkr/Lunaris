package server

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"strings"
	"syscall"
)

// Versions and deleted hard links need their own inode, even on drives that
// allow linked uploads. All targets here are generated names at the drive root.
func snapshotFile(ctx context.Context, v volume, p, dst string, st fs.FileInfo) string {
	check(ctx.Err())
	src, e := v.Root.Open(p)
	check(e)
	defer src.Close()
	opened, e := src.Stat()
	check(e)
	require(opened.Mode().IsRegular() && linkIdentity(opened) == linkIdentity(st), 409, "File changed")
	if !clonePart(v, src, dst) {
		require(fullCopy(ctx, v, src, dst, st.Size()), 409, "File changed during snapshot")
	}
	check(v.Root.Chtimes(dst, st.ModTime(), st.ModTime()))
	snapshot, e := v.Root.Lstat(dst)
	check(e)
	live, e := sharedFile(v.Root, p)
	check(e)
	require(live != nil && linkIdentity(st) == linkIdentity(live) && snapshot.Size() == st.Size() && linkCount(snapshot) == 1, 409, "File changed during snapshot")
	return linkIdentity(snapshot)
}

func trashInode(st fs.FileInfo) string {
	stat := st.Sys().(*syscall.Stat_t)
	return fmt.Sprintf("%d:%d", stat.Dev, stat.Ino)
}

// Keep the live tree intact until every linked file has a private snapshot.
// Persist each staging name before creating it. A crash before the directory
// rename leaves only these disposable files, never a partially deleted tree.
func (s *Server) stageTrash(ctx context.Context, v volume, id, p string, st fs.FileInfo) {
	var size int64
	stageFile := func(name string, info fs.FileInfo) {
		if info.IsDir() {
			return
		}
		size += info.Size()
		if linkCount(info) == 1 {
			return
		}
		part := stage + "-trash-" + token()
		suffix := strings.TrimPrefix(name, p)
		run(s.db, "INSERT INTO trash_snapshots(id,suffix,part,original) VALUES(?,?,?,?)", id, suffix, part, trashInode(info))
		snapshot := snapshotFile(ctx, v, name, part, info)
		run(s.db, "UPDATE trash_snapshots SET snapshot=? WHERE id=? AND suffix=?", snapshot, id, suffix)
	}
	if st.IsDir() {
		v.unrestricted().walk(ctx, p, true, stageFile)
		run(s.db, "UPDATE retained SET size=? WHERE id=?", size, id)
	} else {
		stageFile(p, st)
	}
	check(ctx.Err())
	require(linkIdentity(st) == linkIdentity(v.inspect(p, false)), 409, "Item changed")
}

func (s *Server) abortTrash(v volume, id string) {
	for _, part := range s.textColumn("SELECT part FROM trash_snapshots WHERE id=?", id) {
		if err := v.Root.Remove(part); err != nil && !os.IsNotExist(err) {
			check(err)
		}
	}
	run(s.db, "DELETE FROM retained WHERE id=?", id)
}

// Once the original has moved to the vault, install the staged files there.
// Replaying a completed rename is harmless. An outside writer may have
// changed the old inode's bytes after the move, so match its device and inode.
func (s *Server) installTrashSnapshots(v volume, id string) string {
	var identity string
	for _, row := range s.rows("SELECT suffix,part,original,snapshot FROM trash_snapshots WHERE id=?", id) {
		suffix, part := row["suffix"].(string), row["part"].(string)
		want := row["snapshot"].(string)
		dst := vault(id) + suffix
		if suffix == "" {
			identity = want
		}
		for prefix := range pathComponents(dst) {
			st, err := v.Root.Lstat(prefix)
			check(err)
			if prefix != dst {
				require(st.IsDir(), 409, "Trash folder changed")
				continue
			}
			require(st.Mode().IsRegular(), 409, "Trash file changed")
			if linkIdentity(st) == want {
				break
			}
			require(trashInode(st) == row["original"], 409, "Trash file changed")
			tmp, err := v.Root.Lstat(part)
			check(err)
			require(tmp.Mode().IsRegular() && linkCount(tmp) == 1 && linkIdentity(tmp) == want, 409, "Trash snapshot changed")
			check(v.Root.Rename(part, dst))
			syncParents(v, part, dst)
		}
	}
	return identity
}
