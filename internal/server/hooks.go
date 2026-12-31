package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

type fileEvent struct {
	Time        int64  `json:"time"`
	Volume      string `json:"volume"`
	Actor       string `json:"actor"`
	Operation   string `json:"operation"`
	Path        string `json:"path"`
	Destination string `json:"destination,omitempty"`
}

type eventHook struct {
	executable string
	info       fs.FileInfo
	queue      chan fileEvent
	cancel     context.CancelFunc
	dropped    atomic.Uint64
}

func (s *Server) startEventHook() {
	command := os.Getenv("LUNARIS_EVENT_HOOK")
	if command == "" {
		return
	}
	require(filepath.IsAbs(command), 400, "LUNARIS_EVENT_HOOK requires an absolute path")
	file, e := filepath.EvalSymlinks(command)
	check(e)
	info, e := os.Lstat(file)
	check(e)
	require(info.Mode().IsRegular() && info.Mode()&0111 != 0 && info.Mode()&0022 == 0, 400, "LUNARIS_EVENT_HOOK requires a regular executable without group or world write access")
	require(!containsDir(s.Config.Data, file), 400, "The event hook must be outside Lunaris data")
	for _, location := range s.textColumn("SELECT location FROM volumes UNION " + privateBases) {
		require(!containsDir(location, file), 400, "The event hook must be outside all drives")
	}
	ctx, cancel := context.WithCancel(context.Background())
	h := &eventHook{executable: file, info: info, queue: make(chan fileEvent, 128), cancel: cancel}
	s.events = h
	s.wg.Go(func() {
		for {
			select {
			case <-ctx.Done():
				return
			case event := <-h.queue:
				if ctx.Err() != nil {
					return
				}
				if n := h.dropped.Swap(0); n > 0 {
					s.Logger().Warn("Event hook queue full", "dropped", n)
				}
				if e := h.invoke(ctx, event); e != nil && ctx.Err() == nil {
					s.Logger().Error("Event hook failed", "reason", logReason(e))
				}
			}
		}
	})
}

// Best effort only. Never wait on an external program under a storage lock.
func (s *Server) emitEvent(v volume, actor, op, p, dest string) {
	if v.ID == "" || p == "" {
		return
	}
	for _, name := range []string{p, dest} {
		if name == "" {
			continue
		}
		for part := range strings.SplitSeq(name, "/") {
			if !safeName(part) {
				return
			}
		}
	}
	if s.db != nil {
		// Every published change reaches here, even with hooks disabled.
		// Copies, restores and extractions leave their source untouched.
		if dest != "" {
			s.invalidateFolderSizes(v.ID, dest)
		}
		if dest == "" || op == "move" || op == "rename" {
			s.invalidateFolderSizes(v.ID, p)
		}
		s.auditFile(v, actor, op, p, dest)
	}
	if s.events == nil || v.Personal {
		return
	}
	// Keep the existing hook contract for editor publications.
	if op == "Edit text" {
		op = "upload"
	}
	select {
	case s.events.queue <- fileEvent{now(), v.ID, actor, op, p, dest}:
	default:
		s.events.dropped.Add(1)
	}
}

var errHookChanged = errors.New("event hook changed, restart after verifying the executable")

func (h *eventHook) invoke(parent context.Context, event fileEvent) error {
	// Do not pick up a changed executable until the owner restarts the server.
	info, e := os.Lstat(h.executable)
	if e != nil || !os.SameFile(info, h.info) || stamp(info) != stamp(h.info) || info.Mode() != h.info.Mode() {
		return errHookChanged
	}
	body, e := json.Marshal(event)
	if e != nil {
		return e
	}
	ctx, cancel := context.WithTimeout(parent, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, h.executable)
	cmd.Stdin = bytes.NewReader(append(body, '\n'))
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LANG=C"}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		e := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(e, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return e
	}
	cmd.WaitDelay = time.Second
	return cmd.Run()
}
