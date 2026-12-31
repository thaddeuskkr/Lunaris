package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
)

func (s *Server) Logger() *slog.Logger {
	if s.logger == nil {
		return slog.Default()
	}
	return s.logger
}

func serverLogger(out io.Writer, value string) *slog.Logger {
	var level slog.Level
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "debug":
		level = slog.LevelDebug
	case "", "info":
		level = slog.LevelInfo
	case "warn":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	default:
		fail(400, "LUNARIS_LOG_LEVEL must be debug, info, warn or error")
	}
	return slog.New(slog.NewTextHandler(out, &slog.HandlerOptions{Level: level}))
}

// Only use server-issued identifiers. Older databases may contain arbitrary IDs.
func logID(id string) string {
	if id == "" {
		return "guest"
	}
	if validHex(id, 24) {
		return id[:12]
	}
	return digest(id)[:12]
}

// Faults contain public, application-defined reasons. Raw errors can include
// filesystem paths, callback URLs, provider responses or database values.
func logReason(e any) string {
	if f, ok := e.(fault); ok {
		return f.Message
	}
	if err, ok := e.(error); ok {
		if f := asFault(err); f.Code != 500 {
			return f.Message
		}
		var errno syscall.Errno
		var exit *exec.ExitError
		var coded interface{ Code() int }
		switch {
		case err == errHookChanged, err == errThumbnailPermissions:
			return err.Error()
		case errors.As(err, &errno):
			return errno.Error()
		case errors.As(err, &exit):
			return exit.ProcessState.String()
		case errors.As(err, &coded):
			return fmt.Sprintf("%T (code %d)", coded, coded.Code())
		case errors.Is(err, context.DeadlineExceeded):
			return "Deadline exceeded"
		case errors.Is(err, context.Canceled):
			return "Cancelled"
		case errors.Is(err, io.ErrUnexpectedEOF):
			return "Unexpected end of input"
		}
	}
	return fmt.Sprintf("Operation failed (%T)", e)
}

// Capture the call site while the failed handler is still on the stack.
// Stack dumps and panic values can expose arguments and local paths.
func failureSite() string {
	var pcs [16]uintptr
	n := runtime.Callers(3, pcs[:]) // skip Callers, failureSite and the recovery function
	frames := runtime.CallersFrames(pcs[:n])
	for {
		frame, more := frames.Next()
		if name, ok := strings.CutPrefix(frame.Function, "lunaris/internal/server."); ok &&
			name != "check" && !strings.HasPrefix(name, "checked[") {
			return fmt.Sprintf("%s:%d", filepath.Base(frame.File), frame.Line)
		}
		if !more {
			return ""
		}
	}
}

// Observe writes without buffering responses or hiding deadlines and flushes
// from http.ResponseController. Keep the first final status on stream errors.
type loggedResponse struct {
	http.ResponseWriter
	status  int
	bytes   int64
	actor   string
	failure any
	source  string
	upload  string
	chunk   int
}

// Attach only the ID returned by the ownership or share check. The raw
// request path could contain anything, including a credential.
func logUploadChunk(w http.ResponseWriter, j job, index int) {
	if response, ok := w.(*loggedResponse); ok {
		response.upload, response.chunk = j.ID, index
	}
}

func (w *loggedResponse) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *loggedResponse) WriteHeader(code int) {
	if w.status == 0 && code >= 200 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *loggedResponse) wrote(n int64, err error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	w.bytes += n
	if err != nil {
		w.failure = err
	}
}

func (w *loggedResponse) Write(p []byte) (int, error) {
	n, err := w.ResponseWriter.Write(p)
	w.wrote(int64(n), err)
	return n, err
}

// Keep the underlying server's optimized file-copy path available.
func (w *loggedResponse) ReadFrom(src io.Reader) (int64, error) {
	n, err := io.Copy(w.ResponseWriter, src)
	w.wrote(n, err)
	return n, err
}

func (w *loggedResponse) FlushError() error {
	err := http.NewResponseController(w.ResponseWriter).Flush()
	w.wrote(0, err)
	return err
}

// Log only registered templates. Paths can carry public link credentials,
// filenames and other user input, including on redirects and unknown routes.
func logRoute(r *http.Request) string {
	if _, path, ok := strings.Cut(r.Pattern, " "); ok && !strings.HasPrefix(r.Pattern, "/") {
		return path
	}
	switch r.Pattern {
	case "/":
		return "static"
	case "/api/":
		return "unmatched-api"
	}
	if withinPath("/dav", r.URL.Path) {
		return "/dav/{path...}"
	}
	return "unmatched"
}

func (s *Server) logRequest(r *http.Request, w *loggedResponse, start time.Time) {
	level, msg := slog.LevelDebug, "HTTP request"
	err, _ := w.failure.(error)
	switch {
	case errors.Is(err, context.Canceled) || r.Context().Err() == context.Canceled:
		msg = "HTTP request cancelled"
	case w.failure == http.ErrAbortHandler:
		level, msg = slog.LevelWarn, "HTTP stream aborted"
	case w.status >= 500:
		level, msg = slog.LevelError, "HTTP request failed"
	case w.status == 401 && r.Pattern == "POST /api/v1/login":
		level, msg = slog.LevelWarn, "Failed sign-in"
	case w.status >= 400:
		level, msg = slog.LevelWarn, "HTTP request rejected"
	case w.failure != nil:
		level, msg = slog.LevelError, "HTTP response interrupted"
	case w.status >= 300:
		// Redirects and cache validation are only useful when debugging.
	case strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment") && r.Method != "HEAD":
		level, msg = slog.LevelInfo, "Download"
	case r.Pattern == "POST /api/v1/setup":
		level, msg = slog.LevelInfo, "Setup completed"
	case r.Pattern == "GET /api/v1/files" && r.Method == "GET" && r.URL.Query().Get("dirs") != "1":
		level, msg = slog.LevelInfo, "File listing"
	case r.Pattern == "GET "+publicBase && r.Method == "GET":
		level, msg = slog.LevelInfo, "Public link opened"
	}
	if !s.Logger().Enabled(r.Context(), level) {
		return
	}
	method := r.Method
	switch method {
	case "GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS", "PROPFIND", "MKCOL", "COPY", "MOVE":
	default:
		method = "OTHER"
	}
	args := []any{"method", method, "route", logRoute(r), "status", w.status, "bytes", w.bytes, "duration", time.Since(start).Round(time.Microsecond)}
	if w.actor != "" {
		args = append(args, "actor", logID(w.actor))
	}
	if w.upload != "" {
		args = append(args, "upload", logID(w.upload), "chunk", w.chunk)
	}
	if body, ok := r.Body.(*pacedBody); ok {
		args = append(args, "received_bytes", body.bytes)
	}
	if w.failure != nil && w.failure != http.ErrAbortHandler {
		args = append(args, "reason", logReason(w.failure))
	}
	if w.source != "" {
		args = append(args, "source", w.source)
	}
	s.Logger().Log(r.Context(), level, msg, args...)
}
