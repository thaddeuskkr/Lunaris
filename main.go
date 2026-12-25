package main

import (
	"embed"

	"io/fs"
	"log"
	"lunaris/internal/server"
	"net/http"
	"time"
)

//go:embed all:web/dist
var assets embed.FS

func main() {

	ui, _ := fs.Sub(assets, "web/dist")
	s, err := server.New(ui)
	if err != nil {
		log.Fatal(err)
	}
	defer s.Close()
	log.Println("Lunaris listening on", s.Config.Listen, "at", s.Config.URL)
	if key := s.SetupToken(); key != "" {
		log.Println("One-time setup token:", key)
	}
	log.Fatal((&http.Server{Addr: s.Config.Listen, Handler: s, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 32768}).ListenAndServe())
}
