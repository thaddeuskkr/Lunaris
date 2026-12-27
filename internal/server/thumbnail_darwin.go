package server

import "syscall"

func thumbnailChangeTime(st *syscall.Stat_t) int64 { return st.Ctimespec.Nano() }
