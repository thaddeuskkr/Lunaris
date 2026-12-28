package main

import (
	"context"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"lunaris/internal/server"
)

//go:embed all:web/dist
var assets embed.FS

//go:embed THIRD_PARTY.md
var notices string

func main() {
	if len(os.Args) == 2 && os.Args[1] == "notices" {
		fmt.Print(notices)
		return
	}
	if len(os.Args) >= 2 && os.Args[1] == "raw-preview" {
		if server.RenderRaw(os.Args[2:]...) != nil {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 {
		if len(os.Args) == 2 && os.Args[1] == "prepare-backup" {
			if err := server.PrepareBackup(); err != nil {
				log.Fatal(err)
			}
			return
		}
		if len(os.Args) != 2 || os.Args[1] != "healthcheck" {
			log.Fatal("Usage: lunaris [healthcheck|prepare-backup|notices]")
		}
		if err := healthcheck(os.Getenv("LUNARIS_LISTEN")); err != nil {
			log.Fatal(err)
		}
		return
	}
	ui, err := fs.Sub(assets, "web/dist")
	if err != nil {
		log.Fatal(err)
	}
	s, err := server.New(ui)
	if err != nil {
		log.Fatal(err)
	}
	listener, err := s.Config.Listen.Bind()
	if err != nil {
		s.Close()
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log.Println("Lunaris listening on", listener.Addr(), "at", s.Config.URL)
	if key := s.SetupToken(); key != "" {
		log.Println("One-time setup token:", key)
	}
	h := &http.Server{Handler: s, ConnState: s.ConnState, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 32768}
	if err := serve(ctx, h, listener); err != nil {
		// Active requests can still own volume handles after a timeout.
		log.Fatal(err)
	}
	stop()
	s.Close()
}

// Drain in-flight writes before closing the database and storage roots.
func serve(ctx context.Context, h *http.Server, listener net.Listener) error {
	done := make(chan error, 1)
	go func() { done <- h.Serve(listener) }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		drain, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		return h.Shutdown(drain)
	}
}

// The scratch image has no shell or HTTP client. Probe the internal HTTP
// listener directly without opening SQLite, creating data or using a proxy.
func healthcheck(addr string) error {
	a, err := server.ParseListen(addr)
	if err != nil {
		return err
	}
	transport := &http.Transport{DisableKeepAlives: true}
	host := "localhost"
	if a.Socket != "" {
		transport.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
			return new(net.Dialer).DialContext(ctx, "unix", a.Socket)
		}
	} else {
		if a.Host == "" || a.Host == "0.0.0.0" {
			a.Host = "127.0.0.1"
		} else if a.Host == "::" {
			a.Host = "::1"
		}
		host = net.JoinHostPort(a.Host, a.Port)
	}
	client := http.Client{Timeout: 4 * time.Second, Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Get("http://" + host + "/readyz")
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("readiness: %s", response.Status)
	}
	return nil
}
