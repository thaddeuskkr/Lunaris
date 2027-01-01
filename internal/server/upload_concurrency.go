package server

import (
	"context"
	"sync"
)

// Parallel and Chunks are the defaults for accounts without saved preferences.
// Only ServerVerifications is a shared budget across clients.
type UploadConcurrency struct {
	Hashing             int
	RegisterAhead       int
	Parallel            int
	Verifying           int
	Chunks              int
	MaxParallel         int
	MaxChunks           int
	ServerVerifications int
}

func validChunks(n int) bool {
	return n == 1 || n == 2 || n == 3 || n == 4 || n == 6 || n == 8
}

func (c UploadConcurrency) validate() {
	require(c.Hashing >= 1 && c.Hashing <= 4, 400, "Hash 1–4 files at a time")
	require(c.RegisterAhead >= 0 && c.RegisterAhead <= 6, 400, "Register 0–6 files ahead")
	require(c.MaxParallel >= 1 && c.MaxParallel <= 6 && c.Parallel >= 1 && c.Parallel <= c.MaxParallel, 400, "Choose 1–6 parallel files within the server maximum")
	require(c.Verifying >= 1 && c.Verifying <= 4, 400, "Verify 1–4 files per tab")
	require(validChunks(c.MaxChunks) && validChunks(c.Chunks) && c.Chunks <= c.MaxChunks, 400, "Choose 1, 2, 3, 4, 6 or 8 chunks within the server maximum")
	require(c.ServerVerifications >= 1 && c.ServerVerifications <= 32, 400, "Verify 1–32 files across the server")
}

// Limit whole files separately from the extra workers used within a large
// scan. A live reduction lets running finishes drain without cancelling them.
type verificationPool struct {
	mu            sync.Mutex
	limit, active int
	changed       chan struct{}
}

func (p *verificationPool) notify() {
	if p.changed != nil {
		close(p.changed)
		p.changed = nil
	}
}

func (p *verificationPool) configure(limit int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.limit = limit
	p.notify()
}

// Wait before taking the job lock. Cancellation can still clean up the part,
// and a queued request checks access and job state after it gets a slot.
func (p *verificationPool) acquire(ctx context.Context) func() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for {
		select {
		case <-ctx.Done():
			check(ctx.Err())
		default:
		}
		if p.active < p.limit {
			break
		}
		if p.changed == nil {
			p.changed = make(chan struct{})
		}
		wake := p.changed
		p.mu.Unlock()
		select {
		case <-ctx.Done():
		case <-wake:
		}
		p.mu.Lock()
	}
	p.active++
	return func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.active--
		p.notify()
	}
}
