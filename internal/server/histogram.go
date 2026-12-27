package server

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"io"
)

type histogram struct {
	Luma, Red, Green, Blue [256]uint32
	Pixels                 uint32
	Preview                bool
}

// Use exactly the validated decode path used by thumbnail generation. Do not
// interpret a RAW sensor array as display RGB. Identify preview data explicitly.
func (m *mediaService) histogram(ctx context.Context, in photoInput) []byte {
	f, size := in.f, in.size
	var src image.Image
	if size > 0 && size <= 64<<20 {
		head, _ := io.ReadAll(io.NewSectionReader(f, 0, min(512<<10, size)))
		if _, _, err := image.DecodeConfig(bytes.NewReader(head)); err == nil {
			data := make([]byte, size)
			if _, err = f.ReadAt(data, 0); err == nil {
				src = decodePhoto(data)
			}
			if src == nil {
				return nil
			}
		}
	}
	var h histogram
	if src == nil {
		preview := m.thumbnail(ctx, in, viewerSide)
		if len(preview) == 0 {
			return nil
		}
		src = decodePhoto(preview)
		h.Preview = true
	}
	if src == nil {
		return nil
	}
	bounds := src.Bounds()
	at := pixelReader(src)
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		if ctx.Err() != nil {
			return nil
		}
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, g, b, a := at(x, y)
			if a == 0 {
				continue
			}
			r = (r*255 + a/2) / a
			g = (g*255 + a/2) / a
			b = (b*255 + a/2) / a
			h.Red[r]++
			h.Green[g]++
			h.Blue[b]++
			h.Luma[(2126*r+7152*g+722*b+5000)/10000]++
			h.Pixels++
		}
	}
	if h.Pixels == 0 {
		return nil
	}
	encoded, err := json.Marshal(h)
	check(err)
	return encoded
}
