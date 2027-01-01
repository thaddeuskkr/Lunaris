package server

import (
	"bytes"
	"context"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestMountOpenSSH(t *testing.T) {
	if !flagEnabled(os.Getenv("LUNARIS_TEST_OPENSSH")) {
		t.Skip("Set LUNARIS_TEST_OPENSSH=1 to run the OpenSSH client integration")
	}
	t.Setenv("LUNARIS_SFTP_LISTEN", "127.0.0.1:0")
	t.Setenv("LUNARIS_WEBDAV", "")
	f := setup(t)
	work := t.TempDir()
	_, port, e := net.SplitHostPort(f.s.protocols.listener.Addr().String())
	check(e)
	host := append([]byte("[127.0.0.1]:"+port+" "), ssh.MarshalAuthorizedKey(f.s.sftpSigner().PublicKey())...)
	check(os.WriteFile(filepath.Join(work, "known_hosts"), host, 0600))
	check(os.WriteFile(filepath.Join(work, "askpass"), []byte("#!/bin/sh\nprintenv LUNARIS_TEST_SECRET\n"), 0700))
	sent := bytes.Repeat([]byte("OpenSSH SFTP\n"), 160000)
	check(os.WriteFile(filepath.Join(work, "send.txt"), sent, 0600))
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "sftp", "-F", "/dev/null", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=known_hosts", "-o", "GlobalKnownHostsFile=/dev/null", "-o", "PreferredAuthentications=password", "-P", port, "lunaris@127.0.0.1")
	cmd.Dir = work
	cmd.Env = []string{"PATH=/usr/bin:/bin", "SSH_ASKPASS_REQUIRE=force", "SSH_ASKPASS=" + filepath.Join(work, "askpass"), "LUNARIS_TEST_SECRET=" + f.mountPassword(false).Password}
	cmd.Stdin = strings.NewReader(`ls -1
cd "Shared storage"
mkdir upload
put send.txt upload/file.txt
rename upload/file.txt upload/renamed.txt
ls -la upload
get upload/renamed.txt received.txt
rm upload/renamed.txt
rmdir upload
bye
`)
	log, e := cmd.CombinedOutput()
	if e != nil || !bytes.Contains(log, []byte("\nShared storage\n")) || bytes.Contains(log, []byte(f.vid)) {
		t.Fatalf("%v\n%s", e, log)
	}
	got, e := os.ReadFile(filepath.Join(work, "received.txt"))
	if e != nil || !bytes.Equal(got, sent) {
		t.Fatalf("download mismatch %v\n%s", e, log)
	}
	if _, err := os.Stat(f.file("upload")); err == nil {
		t.Fatalf("directory still exists\n%s", log)
	}
}
