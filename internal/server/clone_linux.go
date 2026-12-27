package server

import (
	"golang.org/x/sys/unix"
	"os"
)

func clonePart(v volume, src *os.File, dst string) bool {
	f, e := v.Root.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	check(e)
	defer f.Close()
	if unix.IoctlFileClone(int(f.Fd()), int(src.Fd())) != nil {
		check(v.Root.Remove(dst))
		return false
	}
	return true
}
