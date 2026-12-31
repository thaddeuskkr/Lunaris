package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"image"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"time"
)

// The single delivery worker keeps just the last thumbnail (including a miss)
// so a share to many recipients doesn't fetch the same picture for each one.
type mailPhoto struct {
	url     string
	jpeg    []byte
	expires time.Time
}

func (p *mailPhoto) load(issuer, picture string) ([]byte, bool) {
	// Only contact the configured provider. The viewer's own CDN is suitable
	// for a browser, but a user's claim must never choose a server-side host.
	if origin := pictureOrigin(picture); origin == "" || origin != pictureOrigin(issuer) {
		return nil, false
	}
	if picture == p.url && time.Now().Before(p.expires) {
		return p.jpeg, false
	}
	*p = mailPhoto{url: picture, jpeg: fetchMailPhoto(picture), expires: time.Now().Add(time.Minute)}
	return p.jpeg, true
}

func fetchMailPhoto(picture string) []byte {
	client := http.Client{
		Timeout:       2 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Get(picture)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	const limit = 2 << 20
	if resp.StatusCode != http.StatusOK || resp.ContentLength > limit {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) > limit {
		return nil
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || max(cfg.Width, cfg.Height) > 2048 {
		return nil
	}
	// Crop to a square before resampling. Never copy original bytes or
	// metadata (which may include location information) into an email.
	src := decodePhoto(data)
	if crop, ok := src.(interface {
		SubImage(image.Rectangle) image.Image
	}); ok {
		b := src.Bounds()
		side := min(b.Dx(), b.Dy())
		start := b.Min.Add(image.Pt((b.Dx()-side)/2, (b.Dy()-side)/2))
		src = crop.SubImage(image.Rect(0, 0, side, side).Add(start))
	}
	var meta mediaMetadata
	parsePhoto(data, &meta)
	return scalePhoto(context.Background(), src, meta.orientation, 80)
}

// The related part belongs to the HTML alternative only. Readers can display
// the picture offline without learning the provider URL.
func relatedHTML(parts *multipart.Writer) *multipart.Writer {
	boundary := token()
	w, err := parts.CreatePart(textproto.MIMEHeader{
		"Content-Type": {fmt.Sprintf(`multipart/related; type="text/html"; boundary=%q`, boundary)},
	})
	check(err)
	related := multipart.NewWriter(w)
	check(related.SetBoundary(boundary))
	return related
}

func writeMailPhoto(related *multipart.Writer, id string, jpeg []byte) {
	w, err := related.CreatePart(textproto.MIMEHeader{
		"Content-Type":              {"image/jpeg"},
		"Content-ID":                {"<" + id + ">"},
		"Content-Disposition":       {"inline"},
		"Content-Transfer-Encoding": {"base64"},
	})
	check(err)
	encoded := base64.StdEncoding.EncodeToString(jpeg)
	for len(encoded) > 0 {
		n := min(len(encoded), 76)
		_, err := io.WriteString(w, encoded[:n]+"\r\n")
		check(err)
		encoded = encoded[n:]
	}
}
