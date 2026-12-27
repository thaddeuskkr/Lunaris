package server

import (
	"golang.org/x/sys/unix"
	"os"
)

// dst is always a generated, single-component staging name.
func clonePart(v volume, src *os.File, dst string) bool {
	dir, e := v.Root.Open(".")
	if e != nil {
		return false
	}
	defer dir.Close()
	if unix.Fclonefileat(int(src.Fd()), int(dir.Fd()), dst, 0) != nil {
		return false
	}
	defer func() {
		if x := recover(); x != nil {
			_ = v.Root.Remove(dst)
			panic(x)
		}
	}()
	check(v.Root.Chmod(dst, 0600))
	return true
}
