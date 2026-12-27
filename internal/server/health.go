package server

import (
	"context"
	"net/http"
	"time"
)

func (s *Server) healthRoutes() {
	s.mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	s.mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		if !s.ready(ctx) {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
}

// Probe actual storage without touching file contents or exposing paths.
// An empty installation must stay reachable for the setup wizard.
func (s *Server) ready(ctx context.Context) (ok bool) {
	defer func() {
		if recover() != nil {
			ok = false
		}
	}()
	if s.moving.Load() != nil || !s.rootsMu.TryRLock() {
		return false
	}
	defer s.rootsMu.RUnlock()
	rows, err := s.db.QueryContext(ctx, `SELECT v.root,v.location,coalesce(m.marker,'') FROM volumes v
 LEFT JOIN storage_markers m ON v.location=m.location
 WHERE v.enabled=1 AND v.id NOT IN (SELECT vid FROM homes)`)
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var key, location, marker string
		if rows.Scan(&key, &location, &marker) != nil || !mounted(s.roots[key], location, marker) {
			return false
		}
	}
	if rows.Err() != nil {
		return false
	}
	bases, err := s.db.QueryContext(ctx, activePrivateMounts)
	if err != nil {
		return false
	}
	defer bases.Close()
	for bases.Next() {
		var base, marker string
		if bases.Scan(&base, &marker) != nil || !homeBaseReady(base, marker) {
			return false
		}
	}
	return bases.Err() == nil && ctx.Err() == nil
}
