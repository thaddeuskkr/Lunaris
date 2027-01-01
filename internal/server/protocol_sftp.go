package server

import (
	"context"
	"crypto/ed25519"
	"errors"
	"io"
	"io/fs"
	"net"
	"os"
	"path"
	"syscall"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// A separate SSH identity belongs to this installation. Never use host SSH
// keys, host users or a system shell. Refuse an unsafe or damaged key.
func (s *Server) sftpSigner() ssh.Signer {
	root, e := os.OpenRoot(s.Config.Data)
	check(e)
	defer root.Close()
	const name = "sftp-ed25519.seed"
	st, e := root.Lstat(name)
	if errors.Is(e, fs.ErrNotExist) {
		key := randBytes(ed25519.SeedSize)
		var f *os.File
		f, e = root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		check(e)
		defer f.Close()
		_, e = f.Write(key)
		check(e)
		check(f.Sync())
		check(f.Close())
		st, e = root.Lstat(name)
	}
	check(e)
	require(st.Mode().IsRegular() && st.Mode().Perm()&0077 == 0 && st.Size() == ed25519.SeedSize && st.Sys().(*syscall.Stat_t).Nlink == 1, 500, "Invalid or insecure SFTP host key")
	key, e := root.ReadFile(name)
	check(e)
	require(len(key) == ed25519.SeedSize, 500, "Invalid SFTP host key")
	signer, e := ssh.NewSignerFromKey(ed25519.NewKeyFromSeed(key))
	check(e)
	return signer
}

func (s *Server) startSFTP(addr string) {
	signer := s.sftpSigner()
	ln, e := net.Listen("tcp", addr)
	check(e)
	s.protocols.listener = ln
	s.protocols.fingerprint = ssh.FingerprintSHA256(signer.PublicKey())
	slots := make(chan struct{}, 32)
	s.wg.Go(func() {
		for {
			conn, e := ln.Accept()
			if e != nil {
				if errors.Is(e, net.ErrClosed) {
					return
				}
				select {
				case <-s.stop:
					return
				case <-time.After(time.Second):
					continue
				}
			}
			select {
			case slots <- struct{}{}:
				s.wg.Go(func() {
					defer func() { <-slots }()
					s.serveSFTP(conn, signer)
				})
			default:
				conn.Close()
			}
		}
	})
}

type sftpConn struct{ net.Conn }

func (c sftpConn) Read(buf []byte) (int, error) {
	_ = c.SetReadDeadline(time.Now().Add(15 * time.Minute))
	return c.Conn.Read(buf)
}
func (c sftpConn) Write(buf []byte) (int, error) {
	_ = c.SetWriteDeadline(time.Now().Add(2 * time.Minute))
	return c.Conn.Write(buf)
}

func (s *Server) serveSFTP(conn net.Conn, signer ssh.Signer) {
	defer conn.Close()
	defer func() {
		if e := recover(); e != nil {
			s.Logger().Error("SFTP session failed", "reason", logReason(e))
		}
	}()
	ready := make(chan struct{})
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-s.stop:
			conn.Close()
		case <-time.After(20 * time.Second):
			conn.Close()
		case <-ready:
			select {
			case <-s.stop:
				conn.Close()
			case <-done:
			}
		case <-done:
		}
	}()
	var secret string
	cfg := &ssh.ServerConfig{MaxAuthTries: 3, PasswordCallback: func(meta ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
		if meta.User() != "lunaris" || s.deviceUser(string(password)).ID == "" {
			s.Logger().Warn("Failed SFTP sign-in")
			return nil, errors.New("invalid app password")
		}
		secret = string(password)
		return nil, nil
	}}
	cfg.AddHostKey(signer)
	server, channels, requests, e := ssh.NewServerConn(sftpConn{conn}, cfg)
	if e != nil {
		return
	}
	defer server.Close()
	go ssh.DiscardRequests(requests)
	for incoming := range channels {
		if incoming.ChannelType() != "session" {
			_ = incoming.Reject(ssh.Prohibited, "SFTP only")
			continue
		}
		ch, reqs, e := incoming.Accept()
		if e != nil {
			return
		}
		defer ch.Close()
		for req := range reqs {
			var subsystem struct{ Name string }
			ok := req.Type == "subsystem" && ssh.Unmarshal(req.Payload, &subsystem) == nil && subsystem.Name == "sftp"
			if req.WantReply {
				_ = req.Reply(ok, nil)
			}
			if !ok {
				continue
			}
			close(ready)
			s.Logger().Info("SFTP session opened")
			defer s.Logger().Info("SFTP session closed")
			go ssh.DiscardRequests(reqs)
			go func() {
				for next := range channels {
					_ = next.Reject(ssh.Prohibited, "One SFTP session per connection")
				}
			}()
			h := &sftpMount{mount: mount{s, secret}, readers: make(chan struct{}, 32)}
			srv := sftp.NewRequestServer(ch, sftp.Handlers{FileGet: h, FilePut: h, FileCmd: h, FileList: h})
			_ = srv.Serve()
			_ = srv.Close()
			return
		}
		return
	}
}

type sftpMount struct {
	mount
	readers chan struct{}
}

// The request server dispatches file operations on its own goroutines.
// Convert API failures at that boundary and never return host paths.
func sftpRecover(err *error) {
	if e := recover(); e != nil {
		*err = sftp.ErrSSHFxFailure
		switch v := e.(type) {
		case fault:
			switch v.Code {
			case 401, 403:
				*err = sftp.ErrSSHFxPermissionDenied
			case 404:
				*err = sftp.ErrSSHFxNoSuchFile
			}
		case error:
			switch {
			case errors.Is(v, fs.ErrNotExist):
				*err = sftp.ErrSSHFxNoSuchFile
			case errors.Is(v, fs.ErrPermission):
				*err = sftp.ErrSSHFxPermissionDenied
			}
		}
	}
}

func (h *sftpMount) Filecmd(r *sftp.Request) (err error) {
	defer sftpRecover(&err)
	op := map[string]string{"Rename": "move", "Mkdir": "mkdir", "Rmdir": "rmdir", "Remove": "remove"}[r.Method]
	if op == "" {
		return sftp.ErrSSHFxOpUnsupported
	}
	h.mutate(r.Context(), op, r.Filepath, r.Target, nil)
	return nil
}

type sftpList struct {
	mount
	vid, p string
	items  []os.FileInfo
	slot   bool
}

func (h *sftpMount) Filelist(r *sftp.Request) (result sftp.ListerAt, err error) {
	defer sftpRecover(&err)
	if r.Method != "List" && r.Method != "Stat" && r.Method != "Lstat" {
		return nil, sftp.ErrSSHFxOpUnsupported
	}
	l := &sftpList{mount: h.mount}
	if r.Method == "List" {
		select {
		case h.s.protocols.listings <- struct{}{}:
			l.slot = true
		default:
			return nil, sftp.ErrSSHFxFailure
		}
		defer func() {
			if result == nil {
				l.Close()
			}
		}()
		st, items := h.list(r.Context(), r.Filepath, true)
		require(st.IsDir(), 409, "Select a directory")
		l.vid = st.driveID
		_, l.p = mountPath(r.Filepath)
		l.items = items
	} else {
		st, _ := h.list(r.Context(), r.Filepath, false)
		l.items = []os.FileInfo{st}
	}
	return l, nil
}
func (l *sftpList) Close() error {
	if l.slot {
		<-l.s.protocols.listings
		l.slot = false
	}
	return nil
}
func (l *sftpList) ListAt(out []os.FileInfo, off int64) (n int, err error) {
	defer sftpRecover(&err)
	if off < 0 || off >= int64(len(l.items)) {
		return 0, io.EOF
	}
	if l.slot {
		l.withUser(context.Background(), false, func(u user) {
			batch := l.items[off:min(int64(len(l.items)), off+int64(len(out)))]
			if l.vid == "" {
				for _, item := range batch {
					l.access(u, item.(mountInfo).driveID, "", List)
				}
				return
			}
			v := l.access(u, l.vid, l.p, List)
			for _, item := range batch {
				require(v.permits(path.Join(l.p, item.Name()), List), 403, "Permission denied")
			}
		})
	}
	n = copy(out, l.items[off:])
	if n < len(out) {
		return n, io.EOF
	}
	return n, nil
}

type sftpReader struct {
	*mountReader
	slots chan struct{}
}

func (h *sftpMount) Fileread(r *sftp.Request) (result io.ReaderAt, err error) {
	defer sftpRecover(&err)
	select {
	case h.readers <- struct{}{}:
	default:
		return nil, sftp.ErrSSHFxFailure
	}
	defer func() {
		if result == nil {
			<-h.readers
		}
	}()
	return &sftpReader{h.open(r.Context(), r.Filepath), h.readers}, nil
}
func (r *sftpReader) Close() error {
	<-r.slots
	if r.file.Close() != nil {
		return sftp.ErrSSHFxFailure
	}
	return nil
}
func (r *sftpReader) ReadAt(buf []byte, offset int64) (n int, err error) {
	defer sftpRecover(&err)
	n, err = r.readAt(buf, offset)
	if err != nil && err != io.EOF {
		return n, sftp.ErrSSHFxFailure
	}
	return
}

func (h *sftpMount) Filewrite(r *sftp.Request) (io.WriterAt, error) {
	return h.OpenFile(r)
}

func (h *sftpMount) OpenFile(r *sftp.Request) (result sftp.WriterAtReaderAt, err error) {
	defer sftpRecover(&err)
	flags := r.Pflags()
	if !flags.Write && !flags.Append {
		return nil, sftp.ErrSSHFxPermissionDenied
	}
	return h.newWriter(r.Context(), r.Filepath, mountWriteOptions{create: flags.Creat, truncate: flags.Trunc, exclusive: flags.Excl, appendOnly: flags.Append, readable: flags.Read, size: -1}), nil
}

func (w *mountWriter) WriteAt(b []byte, offset int64) (n int, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	defer func() {
		if err != nil {
			w.failed = true
		}
	}()
	defer sftpRecover(&err)
	return w.writeAt(b, offset)
}
func (w *mountWriter) ReadAt(b []byte, offset int64) (n int, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	defer sftpRecover(&err)
	require(w.readable, 403, "Write-only handle")
	w.withUser(w.ctx, false, func(u user) { w.access(u, w.job.Volume, w.job.Path, w.rights) })
	down := w.cap.down.admin
	down.streams.Add(1)
	defer down.streams.Add(-1)
	n, err = w.file.ReadAt(b, offset)
	if n > 0 {
		check(down.wait(w.ctx, n))
		down.bytes.Add(int64(n))
	}
	if err != nil && err != io.EOF {
		return n, sftp.ErrSSHFxFailure
	}
	return
}
func (w *mountWriter) TransferError(error) {
	w.mu.Lock()
	w.failed = true
	w.mu.Unlock()
}
func (w *mountWriter) Close() (err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	defer sftpRecover(&err)
	defer w.cleanup()
	w.publish()
	return nil
}
