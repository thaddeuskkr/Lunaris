//go:build !linux && !darwin

package server

import "os"

func clonePart(v volume, src *os.File, dst string) bool { return false }
