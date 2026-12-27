package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestShutdownDrainsRequest(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	draining := make(chan struct{})
	h := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stop()
		// Hold this request until the server has started shutting down.
		select {
		case <-draining:
			io.WriteString(w, "finished")
		case <-r.Context().Done():
			t.Error("request interrupted")
		}
	})}
	h.RegisterOnShutdown(func() { close(draining) })
	done := make(chan error, 1)
	go func() { done <- serve(ctx, h, listener) }()
	client := http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get("http://" + listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil || string(data) != "finished" {
		t.Fatalf("response %q, %v", data, err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestHealthcheck(t *testing.T) {
	for _, status := range []int{200, 302, 503} {
		h := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/readyz" {
				t.Error("not a readiness probe")
			}
			w.WriteHeader(status)
		}))
		err := healthcheck(h.Listener.Addr().String())
		h.Close()
		if (err == nil) != (status == 200) {
			t.Fatalf("status=%d error=%v", status, err)
		}
	}
}
