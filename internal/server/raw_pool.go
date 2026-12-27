package server

import (
	"context"
	"sync"
)

const (
	defaultRawMiB     = 128
	maxRawMiB         = 256 // also the upper bound of the RAW index scan
	maxRawConcurrency = 8
)

type RawPreviewSettings struct {
	MaxFileMiB     int
	TimeoutSeconds int
	Concurrency    int
}

func (r RawPreviewSettings) validate() {
	require(r.MaxFileMiB >= 1 && r.MaxFileMiB <= maxRawMiB, 400, "RAW file size must be 1–256 MiB")
	require(r.TimeoutSeconds >= 1 && r.TimeoutSeconds <= 600, 400, "RAW timeout must be 1–600 seconds")
	require(r.Concurrency >= 1 && r.Concurrency <= maxRawConcurrency, 400, "Concurrent RAW previews must be 1–8")
}

// One live budget across scans, signed-in viewers and public links. Track
// viewer keys so requests for multiple sizes of one RAW share its render.
// Lowering the limit never interrupts active work or starts a second pool.
type rawPool struct {
	mu          sync.Mutex
	limits      RawPreviewSettings
	active      map[string]bool
	interactive int
	changed     chan struct{}
}

func (p *rawPool) notify() {
	if p.changed != nil {
		close(p.changed)
		p.changed = nil
	}
}

func (p *rawPool) configure(limits RawPreviewSettings) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.limits = limits
	p.notify()
}

// Acquire takes a snapshot at admission so queued work observes new settings.
// Interactive requests get the next free slot before speculative scan work.
func (p *rawPool) acquire(ctx context.Context, key string, background bool) (RawPreviewSettings, func()) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !background {
		p.interactive++
		defer func() {
			p.interactive--
			if p.interactive == 0 {
				p.notify()
			}
		}()
	}
	for ctx.Err() == nil {
		if len(p.active) < p.limits.Concurrency && !p.active[key] && (!background || p.interactive == 0) {
			if p.active == nil {
				p.active = make(map[string]bool)
			}
			p.active[key] = true
			return p.limits, func() {
				p.mu.Lock()
				defer p.mu.Unlock()
				delete(p.active, key)
				p.notify()
			}
		}
		if p.changed == nil {
			p.changed = make(chan struct{})
		}
		changed := p.changed
		p.mu.Unlock()
		select {
		case <-ctx.Done():
		case <-changed:
		}
		p.mu.Lock()
	}
	return RawPreviewSettings{}, nil
}
