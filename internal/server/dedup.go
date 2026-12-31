package server

import (
	"context"
	"io"
	"io/fs"
	"os"
	"syscall"
	"time"
)

func linkCount(info fs.FileInfo) int {
	return int(info.Sys().(*syscall.Stat_t).Nlink)
}

// Called under mu before linking and again with the final name at publication.
// Account for every other name on the inode. An unknown external link, another
// owner's file, a different audience or an unverified index hit rules it out.
func (s *Server) mayLinkUpload(v volume, j job, target string, info fs.FileInfo, names int) bool {
	if v.rules.Deduplication != "hardlink" || names < 1 || j.Size == 0 ||
		!info.ModTime().Equal(time.UnixMilli(j.Mtime)) || info.Mode() != 0600 ||
		!v.permits(target, List|Read|Write) {
		return false
	}
	version := stamp(info)
	paths := s.textColumn(`SELECT DISTINCT u.target FROM uploads u
 WHERE u.uid=? AND u.vid=? AND u.key=(SELECT key FROM uploads WHERE id=?)
 AND u.state='done' AND u.stamp=? AND (? OR EXISTS(
 SELECT 1 FROM files f JOIN ownership o ON f.id=o.fid
 WHERE f.vid=u.vid AND f.path=u.target AND o.uid=u.uid))`, j.UID, v.ID, j.ID, version, v.Personal)
	if len(paths) != names {
		return false
	}
	links := s.linkLocations(v.ID)
	if links.linked[target] || links.contains(target) {
		return false
	}
	var sources taskPaths
	for _, p := range paths {
		if !v.permits(p, List|Read) || accessChanges(v, p, target) || links.linked[p] || links.contains(p) {
			return false
		}
		st, err := sharedFile(v.Root, p)
		if err != nil || st == nil || !os.SameFile(info, st) || stamp(st) != version {
			return false
		}
		sources.add(v.ID, p)
	}
	s.tasks.mu.Lock()
	defer s.tasks.mu.Unlock()
	return !s.tasks.inUse(sources, "")
}

// Only a completely verified upload may take the hard-link fallback. The part
// is read-only to the transfer engine until it is either published or detached.
func (s *Server) reusePart(ctx context.Context, v volume, j job, src string, f *os.File, st fs.FileInfo) bool {
	if v.rules.Deduplication != "disabled" && clonePart(v, f, j.part()) {
		return true
	}
	if s.mayLinkUpload(v, j, j.Destination, st, linkCount(st)) && v.Root.Link(src, j.part()) == nil {
		linked := checked(v.Root.Lstat(j.part()))
		if linked.Mode().IsRegular() && os.SameFile(st, linked) && stamp(st) == stamp(linked) {
			return true
		}
		removePart(v, j)
	}
	return fullCopy(ctx, v, f, j.part(), j.Size)
}

func fullCopy(ctx context.Context, v volume, src *os.File, dst string, size int64) bool {
	out, e := v.Root.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	check(e)
	defer out.Close()
	n, e := io.Copy(out, progressReader{ctx, io.NewSectionReader(src, 0, size)})
	check(e)
	if n != size {
		return false
	}
	check(out.Sync())
	check(out.Close())
	return true
}

// A policy, permission or source change can invalidate a link while a job is
// paused. Detach only the reserved name, including for pre-upgrade uploads.
func (s *Server) detachLinkedPart(ctx context.Context, v volume, j job, src *os.File, info fs.FileInfo, hashes string) (*os.File, fs.FileInfo) {
	id := token()
	run(s.db, "INSERT INTO copy_stages(id,vid) VALUES(?,?)", id, v.ID)
	defer s.dropCopyStage(v, id)
	tmp := copyStage(id)
	if v.rules.Deduplication == "disabled" || !clonePart(v, src, tmp) {
		require(fullCopy(ctx, v, src, tmp, j.Size), 409, "Staging file changed")
	}
	f, e := v.Root.Open(tmp)
	check(e)
	ready := false
	defer func() {
		if !ready {
			f.Close()
		}
	}()
	st, e := f.Stat()
	check(e)
	require(st.Size() == j.Size && linkCount(st) == 1 && len(j.verify(ctx, f, hashes)) == 0, 409, "Staging file changed")
	live, e := v.Root.Lstat(j.part())
	check(e)
	require(os.SameFile(info, live) && stamp(live) == stamp(info), 409, "Staging file changed")
	check(v.Root.Rename(tmp, j.part()))
	ready = true
	return f, st
}
