package server

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type ListenAddress struct {
	Host, Port, Socket string
}

// ParseListen is shared with the readiness probe, which runs without opening
// the database or requiring the public origin.
func ParseListen(value string) (ListenAddress, error) {
	if value == "" {
		value = "127.0.0.1:8080"
	}
	if path, ok := strings.CutPrefix(value, "unix:"); ok {
		if !filepath.IsAbs(path) || strings.HasSuffix(path, "/") || filepath.Base(path) == "." || filepath.Base(path) == ".." {
			return ListenAddress{}, errors.New("LUNARIS_LISTEN requires an absolute socket path such as unix:/run/lunaris/lunaris.sock")
		}
		return ListenAddress{Socket: path}, nil
	}
	host, port, err := net.SplitHostPort(value)
	if err != nil {
		return ListenAddress{}, fmt.Errorf("LUNARIS_LISTEN: %w", err)
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 {
		return ListenAddress{}, errors.New("invalid LUNARIS_LISTEN port")
	}
	return ListenAddress{Host: host, Port: port}, nil
}

func (a ListenAddress) Bind() (net.Listener, error) {
	if a.Socket == "" {
		return net.Listen("tcp", net.JoinHostPort(a.Host, a.Port))
	}
	addr := &net.UnixAddr{Net: "unix", Name: a.Socket}
	ln, err := net.ListenUnix("unix", addr)
	if errors.Is(err, syscall.EADDRINUSE) && removeStaleSocket(a.Socket) {
		ln, err = net.ListenUnix("unix", addr)
	}
	if err != nil {
		return nil, err
	}
	// Go normally unlinks the pathname unconditionally on Close. Only
	// clean up the socket we bound, even if an operator replaces it.
	ln.SetUnlinkOnClose(false)
	info, err := os.Lstat(a.Socket)
	if err != nil || info.Mode()&os.ModeSocket == 0 {
		ln.Close()
		return nil, fmt.Errorf("socket path changed during startup: %s", a.Socket)
	}
	listener := &socketListener{ln, info}
	if err := os.Chmod(a.Socket, 0660); err != nil {
		listener.Close()
		return nil, err
	}
	return listener, nil
}

type socketListener struct {
	*net.UnixListener
	info os.FileInfo
}

func (l *socketListener) Close() error {
	removeSocket(l.Addr().String(), l.info)
	return l.UnixListener.Close()
}

// The socket directory must be writable only by the service account.
func removeSocket(path string, expected os.FileInfo) bool {
	current, err := os.Lstat(path)
	return err == nil && current.Mode()&os.ModeSocket != 0 && os.SameFile(current, expected) && syscall.Unlink(path) == nil
}

func removeStaleSocket(path string) bool {
	info, err := os.Lstat(path)
	if err != nil || info.Mode()&os.ModeSocket == 0 || int(info.Sys().(*syscall.Stat_t).Uid) != os.Geteuid() {
		return false
	}
	conn, err := net.DialTimeout("unix", path, time.Second)
	if err == nil {
		conn.Close()
		return false
	}
	// A timeout, permission error or another socket type is not evidence
	// that the previous server has exited.
	return errors.Is(err, syscall.ECONNREFUSED) && removeSocket(path, info)
}

type proxyRange struct{ first, last netip.Addr }

type proxyTrust struct {
	unix     bool
	networks []netip.Prefix
	ranges   []proxyRange
}

// Parse the entire list at startup. Never continue with a partial trust list.
func parseTrustedProxies(raw string, listen ListenAddress) proxyTrust {
	var trust proxyTrust
	if raw == "" {
		return trust
	}
	if listen.Socket != "" {
		require(raw == "unix", 400, "Set LUNARIS_TRUSTED_PROXIES to unix for a Unix socket listener")
		return proxyTrust{unix: true}
	}
	for entry := range strings.SplitSeq(raw, ",") {
		entry = strings.TrimSpace(entry)
		if strings.Contains(entry, "/") {
			prefix, err := netip.ParsePrefix(entry)
			require(err == nil, 400, "Invalid CIDR in LUNARIS_TRUSTED_PROXIES")
			// Match IPv4-mapped networks against the same unmapped peers as IPv4.
			if prefix.Addr().Is4In6() {
				require(prefix.Bits() >= 96, 400, "Invalid IPv4-mapped CIDR in LUNARIS_TRUSTED_PROXIES")
				prefix = netip.PrefixFrom(prefix.Addr().Unmap(), prefix.Bits()-96)
			}
			require(prefix.Bits() > 0 && !prefix.Addr().IsUnspecified(), 400, "Specify a proxy network in LUNARIS_TRUSTED_PROXIES")
			trust.networks = append(trust.networks, prefix.Masked())
			continue
		}
		first, last, interval := strings.Cut(entry, "-")
		start := proxyIP(first)
		end := start
		if interval {
			end = proxyIP(last)
			require(start.BitLen() == end.BitLen() && !end.Less(start), 400, "Invalid IP range in LUNARIS_TRUSTED_PROXIES")
		}
		trust.ranges = append(trust.ranges, proxyRange{start, end})
	}
	return trust
}

func proxyIP(value string) netip.Addr {
	ip, err := netip.ParseAddr(strings.TrimSpace(value))
	require(err == nil && ip.Zone() == "" && !ip.Unmap().IsUnspecified(), 400, "LUNARIS_TRUSTED_PROXIES requires proxy IPs, CIDRs or IP ranges for a TCP listener")
	return ip.Unmap()
}

func (p proxyTrust) contains(ip netip.Addr) bool {
	for _, network := range p.networks {
		if network.Contains(ip) {
			return true
		}
	}
	for _, interval := range p.ranges {
		if !ip.Less(interval.first) && !interval.last.Less(ip) {
			return true
		}
	}
	return false
}

// Derive the immediate peer and its trust from the transport alone. Unix client addresses
// can be empty or caller-chosen, so check the actual local endpoint.
func (c Config) peer(r *http.Request) (string, bool) {
	if c.Listen.Socket != "" {
		local, ok := r.Context().Value(http.LocalAddrContextKey).(*net.UnixAddr)
		if ok && local.Net == "unix" && local.Name == c.Listen.Socket {
			return "unix", c.trustedProxies.unix
		}
		return "", false
	}
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil || peer.Addr().Zone() != "" {
		return "", false
	}
	ip := peer.Addr().Unmap()
	return ip.String(), c.trustedProxies.contains(ip)
}
