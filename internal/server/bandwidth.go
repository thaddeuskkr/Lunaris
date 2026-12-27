package server

import (
	"context"
	"io"
	"net/http"
	"sync/atomic"
	"time"
)

// One FIFO per direction per account. A stream holds the turn for at most
// 50 ms, even when parallel uploads have reserved many chunks.
type flow struct {
	bytes, streams atomic.Int64
}
type pacing struct {
	*flow
	// Transfers that ignore the account preference (including public
	// links) still share the administrator's finite byte budget and FIFO.
	admin *pacing
	rate  atomic.Int64
	turn  chan struct{}
}
type bandwidth struct{ up, down pacing }

type bandwidthCap struct {
	Upload   int `json:"upload"`
	Download int `json:"download"`
}

func (s *Server) bandwidthCap(uid string) (cap bandwidthCap) {
	check(s.db.QueryRow(`SELECT coalesce(max(upload),0),coalesce(max(download),0) FROM bandwidth_limits WHERE uid=?`, uid).Scan(&cap.Upload, &cap.Download))
	return
}
func (p *pacing) configure(personal, ceiling int) {
	if p.admin == nil {
		p.flow = &flow{}
		p.turn = make(chan struct{}, 1)
		p.admin = &pacing{turn: p.turn, flow: p.flow}
	}
	if ceiling != 0 && (personal == 0 || ceiling < personal) {
		personal = ceiling
	}
	p.admin.rate.Store(int64(ceiling) * 1024)
	p.rate.Store(int64(personal) * 1024)
}
func (b *bandwidth) set(p transferPreferences, cap bandwidthCap) {
	b.up.configure(p.UploadLimit, cap.Upload)
	b.down.configure(p.DownloadLimit, cap.Download)
}
func (s *Server) reloadRates(uid string) {
	s.bandwidthMu.Lock()
	defer s.bandwidthMu.Unlock()
	if cached, ok := s.bandwidth.Load(uid); ok {
		cached.(*bandwidth).set(s.preferences(uid).Transfers, s.bandwidthCap(uid))
	}
}
func (s *Server) limits(uid string) *bandwidth {
	if b, ok := s.bandwidth.Load(uid); ok {
		return b.(*bandwidth)
	}
	s.bandwidthMu.Lock()
	defer s.bandwidthMu.Unlock()
	if b, ok := s.bandwidth.Load(uid); ok {
		return b.(*bandwidth)
	}
	b := &bandwidth{}
	b.set(s.preferences(uid).Transfers, s.bandwidthCap(uid))
	s.bandwidth.Store(uid, b)
	return b
}
func (p *pacing) quantum(n int) int {
	if r := p.rate.Load(); r != 0 {
		return min(n, max(1, int(r/20)), 64<<10)
	}
	return n
}
func (p *pacing) wait(ctx context.Context, n int) error {
	for n > 0 && p.rate.Load() != 0 {
		select {
		case p.turn <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		}
		rate := p.rate.Load()
		if rate == 0 {
			<-p.turn
			break
		}
		size := min(n, int(rate/20))
		timer := time.NewTimer(time.Duration(size) * time.Second / time.Duration(rate))
		select {
		case <-ctx.Done():
			timer.Stop()
			<-p.turn
			return ctx.Err()
		case <-timer.C:
		}
		<-p.turn
		n -= size
	}
	return ctx.Err()
}

type pacedBody struct {
	io.ReadCloser
	ctx     context.Context
	up      *pacing
	control *http.ResponseController
	last    time.Time
	bytes   int64
}

func (b *pacedBody) Read(data []byte) (int, error) {
	n, err := b.ReadCloser.Read(data[:b.up.quantum(len(data))])
	if n > 0 {
		b.bytes += int64(n)
		b.up.bytes.Add(int64(n))
		if e := b.up.wait(b.ctx, n); e != nil {
			return 0, e
		}
		if time.Since(b.last) > time.Minute {
			b.last = time.Now()
			_ = b.control.SetReadDeadline(b.last.Add(15 * time.Minute))
		}
	}
	return n, err
}

type pacedDownload struct {
	http.ResponseWriter
	ctx    context.Context
	down   *pacing
	bytes  int64
	status int
}

func (d *pacedDownload) Unwrap() http.ResponseWriter { return d.ResponseWriter }
func (d *pacedDownload) WriteHeader(status int) {
	d.status = status
	d.ResponseWriter.WriteHeader(status)
}
func (d *pacedDownload) Write(buf []byte) (int, error) {
	if d.status != 0 && d.status != 200 && d.status != 206 {
		return d.ResponseWriter.Write(buf)
	}
	total := 0
	for len(buf) > 0 {
		size := d.down.quantum(len(buf))
		if err := d.down.wait(d.ctx, size); err != nil {
			return total, err
		}
		n, err := d.ResponseWriter.Write(buf[:size])
		d.bytes += int64(n)
		d.down.bytes.Add(int64(n))
		total += n
		if err != nil {
			return total, err
		}
		if n != size {
			return total, io.ErrShortWrite
		}
		buf = buf[n:]
	}
	return total, nil
}
func transferDay() int64 { return now() / 86400 }
func transferUsage(db executor, uid string, up, down, upMS, downMS, verified, reused int64) {
	run(db, `INSERT INTO transfer_usage SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE EXISTS (SELECT 1 FROM users WHERE id=?1) ON CONFLICT(uid,day) DO UPDATE SET
 sent=sent+excluded.sent,received=received+excluded.received,send_ms=send_ms+excluded.send_ms,receive_ms=receive_ms+excluded.receive_ms,
 verified=verified+excluded.verified,reused=reused+excluded.reused`, uid, transferDay(), up, down, upMS, downMS, verified, reused)
}

func (p *pacing) upload(w http.ResponseWriter, r *http.Request) *pacedBody {
	b := &pacedBody{ReadCloser: r.Body, up: p, ctx: r.Context(), control: http.NewResponseController(w), last: time.Now()}
	r.Body = b
	p.streams.Add(1)
	return b
}
func (p *pacing) download(w http.ResponseWriter, r *http.Request) *pacedDownload {
	p.streams.Add(1)
	return &pacedDownload{ResponseWriter: w, ctx: r.Context(), down: p}
}

// Personal transfer preferences exclude previews, protocol mounts and
// guest traffic. The administrator's ceiling also covers these streams.
func (s *Server) metered(pattern string, fn endpoint) endpoint {
	return func(w http.ResponseWriter, r *http.Request, u user) {
		switch pattern {
		case "PUT /api/v1/uploads/{id}/{index}":
			b := s.limits(u.ID).up.upload(w, r)
			defer b.up.streams.Add(-1)
			start := time.Now()
			defer func() {
				if b.bytes > 0 {
					transferUsage(s.db, u.ID, b.bytes, 0, max(1, time.Since(start).Milliseconds()), 0, 0, 0)
				}
			}()
		case "GET /api/v1/jobs/{id}/archive", "GET /api/v1/downloads/{id}", "GET /api/v1/files/{id}", "GET /api/v1/uploads/{id}/content", "GET /api/v1/archives/{id}", "POST /api/v1/archive":
			if r.Method != "HEAD" {
				if pattern == "GET /api/v1/files/{id}" && r.URL.Query().Has("preview") {
					d := s.limits(u.ID).down.admin.download(w, r)
					defer d.down.streams.Add(-1)
					fn(d, r, u)
					return
				}
				d := s.limits(u.ID).down.download(w, r)
				defer d.down.streams.Add(-1)
				start := time.Now()
				defer func() {
					if d.bytes > 0 {
						transferUsage(s.db, u.ID, 0, d.bytes, 0, max(1, time.Since(start).Milliseconds()), 0, 0)
					}
				}()
				w = d
			}
		case "GET /api/v1/incoming/{id}", "GET /api/v1/files/{id}/stream", "GET /api/v1/files/{id}/thumbnail", "GET /api/v1/files/{id}/waveform", "GET /api/v1/files/{id}/histogram":
			if r.Method != "HEAD" {
				d := s.limits(u.ID).down.admin.download(w, r)
				defer d.down.streams.Add(-1)
				w = d
			}
		}
		fn(w, r, u)
	}
}
func (s *Server) transferStats(w http.ResponseWriter, r *http.Request, u user) {
	rows := s.rows(`SELECT coalesce(sum(sent),0) sent,coalesce(sum(received),0) received,coalesce(sum(verified),0) verified,
 coalesce(sum(reused),0) reused,coalesce(sum(send_ms),0) sendMS,coalesce(sum(receive_ms),0) receiveMS FROM transfer_usage WHERE uid=? AND day>=?`, u.ID, transferDay()-29)
	respond(w, rows[0])
}
