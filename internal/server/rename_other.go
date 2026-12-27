//go:build !linux && !darwin

package server

import "errors"

func exclusiveRename(from int, src string, to int, dst string) error {
	return errors.ErrUnsupported
}
