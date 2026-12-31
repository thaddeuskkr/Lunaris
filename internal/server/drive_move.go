package server

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"io/fs"
	"path"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// Only bytes already charged to this account and released by the move
// offset the destination charge. Never lend a pending deletion to another
// job. The full stage size and file count remain available for disk checks
// and for validating resumable copies.
type moveCredit struct {
	account, drive, files int64
}

func (c moveCredit) store(db executor, id string) {
	run(db, "INSERT OR REPLACE INTO move_credits(id,account,drive,files) VALUES(?,?,?,?)", id, c.account, c.drive, c.files)
}

func (s *Server) chargedTo(u user, v volume, p string) bool {
	if v.Personal {
		return u.home != nil && u.home.ID == v.ID
	}
	return s.exists(`SELECT 1 FROM files f JOIN ownership o ON o.fid=f.id
 WHERE f.vid=? AND f.path=? AND o.uid=?`, v.ID, p, u.ID)
}

type treeSize struct {
	bytes, files int64
	credit       moveCredit
	linked       bool
}

// A listing can silently skip symlinks, special files and reserved names.
// A directory rename would include them, so inspect every raw entry before
// allowing either kind of cross-drive move.
func walkMove(ctx context.Context, from volume, p string, visit func(string, fs.FileInfo)) {
	dir := checked(from.Root.Open(p))
	defer dir.Close()
	for {
		check(ctx.Err())
		names, err := dir.Readdirnames(256)
		for _, name := range names {
			require(safeName(name), 409, "Folder contains an unsupported entry. Original kept.")
			child := path.Join(p, name)
			st := from.inspect(child, false)
			visit(child, st)
			if st.IsDir() {
				walkMove(ctx, from, child, visit)
			}
		}
		if err == io.EOF {
			return
		}
		check(err)
	}
}

func (s *Server) measureTree(ctx context.Context, u user, from, to volume, src, dst string, st fs.FileInfo, move bool, replace *replacement) treeSize {
	var n treeSize
	add := func(name string, info fs.FileInfo) {
		if move {
			target := dst + strings.TrimPrefix(name, src)
			valid(target)
			require(to.permits(target, Write), 403, "Destination permission denied")
		}
		if info.IsDir() {
			return
		}
		require(info.Size() >= to.rules.MinSize && (to.rules.MaxSize == 0 || info.Size() <= to.rules.MaxSize), 413, "File outside destination size limits")
		n.files++
		n.bytes += info.Size()
		require(n.bytes >= 0, 413, "Selection too large")
		if move {
			n.linked = n.linked || linkCount(info) != 1
			if from.Retention == 0 && s.chargedTo(u, from, name) {
				n.credit.account += info.Size()
			}
		}
	}
	add(src, st)
	if st.IsDir() {
		if move {
			walkMove(ctx, from, src, add)
		} else {
			from.walk(ctx, src, true, add)
		}
	}
	if move && replace != nil {
		old := to.inspect(dst, false)
		require(linkIdentity(old) == replace.identity, 409, "Destination changed")
		n.credit.files = 1
		if to.Retention == 0 {
			n.credit.drive = min(old.Size(), n.bytes)
			if s.chargedTo(u, to, dst) {
				n.credit.account += min(old.Size(), n.bytes-n.credit.account)
			}
		}
	}
	return n
}

// A cross-drive rename has the same public identity and ownership rules as
// a verified copy followed by deletion. Keep new IDs and retire old links,
// uploads and expiry records in the same transaction.
func recordDestination(ctx context.Context, t *sql.Tx, to volume, dst, uid string, source volume, p string, st fs.FileInfo) {
	deleteFileTree(t, to.ID, dst)
	if to.Personal {
		return
	}
	if st.IsDir() {
		source.unrestricted().walk(ctx, p, true, func(name string, info fs.FileInfo) {
			if !info.IsDir() {
				attribute(t, to.ID, dst+strings.TrimPrefix(name, p), uid, info.Size())
			}
		})
	} else {
		attribute(t, to.ID, dst, uid, st.Size())
	}
}

// Reuse replacement recovery for the destination, including retained
// versions. An extra row distinguishes a cross-drive source from a stage.
func (s *Server) recordDriveRename(from, to volume, src, dst string, st fs.FileInfo, uid string, intent *replacement) {
	s.tx(func(t *sql.Tx) {
		recordReplacement(t, to, intent, src, dst, st, uid, false)
		run(t, "INSERT INTO drive_renames(id,source) VALUES(?,?)", intent.job, from.ID)
	})
}

// A device match is only a hint. Separate mounts of one filesystem can
// still return EXDEV. Never turn a conflict or permission error into a copy.
func (s *Server) renameAcross(ctx context.Context, u user, from, to volume, src, dst string, st fs.FileInfo, n treeSize, replace *replacement) bool {
	parentInfo := to.inspect(parent(dst), false)
	if st.Sys().(*syscall.Stat_t).Dev != parentInfo.Sys().(*syscall.Stat_t).Dev {
		return false
	}
	srcDir, err := from.Root.Open(path.Dir(src))
	check(err)
	defer srcDir.Close()
	dstDir, err := to.Root.Open(path.Dir(dst))
	check(err)
	defer dstDir.Close()

	s.admitTree(ctx, u, to, n, "", n.bytes)
	j := fileWork(ctx)
	if j != nil {
		j.phase("finalizing")
	}
	check(ctx.Err())
	j.beginPublish(ctx)
	intent := replace
	if intent == nil {
		intent = &replacement{job: token()}
		defer s.resolveReplacement(to, intent.job)
	}
	s.recordDriveRename(from, to, src, dst, st, u.ID, intent)
	renamed := func() bool {
		t, err := s.db.Begin()
		check(err)
		defer t.Rollback()
		recordDestination(ctx, t, to, dst, u.ID, from, src, st)
		retireSource(t, from.ID, src)
		finishReplacement(t, to.ID, dst, intent.job)
		require(mediaIdentity(from.inspect(src, false)) == mediaIdentity(st), 409, "Source changed")
		check(ctx.Err())
		if replace == nil {
			err = exclusiveRename(int(srcDir.Fd()), path.Base(src), int(dstDir.Fd()), path.Base(dst))
		} else {
			require(linkIdentity(to.inspect(dst, false)) == replace.identity, 409, "Destination changed. Review the conflict again.")
			err = unix.Renameat(int(srcDir.Fd()), path.Base(src), int(dstDir.Fd()), path.Base(dst))
		}
		if errors.Is(err, syscall.EXDEV) {
			return false
		}
		require(!errors.Is(err, fs.ErrExist), 409, "Destination exists")
		check(err)
		s.invalidateUsage(from.ID)
		s.invalidateUsage(to.ID)
		check(dstDir.Sync())
		check(srcDir.Sync())
		check(t.Commit())
		return true
	}()
	if !renamed {
		// The syscall changed neither path. Undo only the publication intent
		// so the existing staged-copy worker can still resume on shutdown.
		run(s.db, "DELETE FROM replacements WHERE id=?", intent.job)
		if j != nil {
			run(s.db, "UPDATE job_recovery SET publishing=0 WHERE job=?", j.id)
			j.publishing = false
		}
	}
	return renamed
}
