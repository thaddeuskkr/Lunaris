package server

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"image"
	imgcolor "image/color"
	"image/jpeg"
	"os"
	"time"
)

const iconSide = 128

// The camera's JPEG thumbnail is in IFD1, following the primary TIFF directory.
// All offsets are relative to this APP1 segment. Never serve its bytes directly.
func cameraIcon(tiff []byte) []byte {
	bo := photoOrder(tiff)
	if bo == nil {
		return nil
	}
	directory := func(offset uint32) ([]byte, uint32) {
		if offset < 8 || uint64(offset)+2 > uint64(len(tiff)) {
			return nil, 0
		}
		dir := tiff[offset:]
		count := int(bo.Uint16(dir))
		end := 2 + 12*count
		if count > 512 || end+4 > len(dir) {
			return nil, 0
		}
		return dir[2:end], bo.Uint32(dir[end:])
	}
	_, next := directory(bo.Uint32(tiff[4:]))
	entries, _ := directory(next)
	var offset, length uint32
	for len(entries) > 0 {
		entry := entries[:12]
		entries = entries[12:]
		if bo.Uint16(entry[2:]) != 4 || bo.Uint32(entry[4:]) != 1 {
			continue
		}
		switch bo.Uint16(entry) {
		case 0x0201:
			offset = bo.Uint32(entry[8:])
		case 0x0202:
			length = bo.Uint32(entry[8:])
		}
	}
	if offset < 8 || length == 0 || uint64(offset)+uint64(length) > uint64(len(tiff)) {
		return nil
	}
	src := tiff[offset : offset+length]
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(src))
	if err != nil || min(cfg.Width, cfg.Height) < 64 || max(cfg.Width, cfg.Height) > 512 {
		return nil
	}
	return src
}

func (m *mediaService) thumbnail(ctx context.Context, in photoInput, side int) []byte {
	f, name := in.f, in.name
	if mediaType(name) == "audio" {
		peaks := m.peaks(ctx, f)
		if len(peaks) == 0 {
			return nil
		}
		img := image.NewRGBA(image.Rect(0, 0, 320, 160))
		for x := range 320 {
			peak := max(1, int(peaks[x/2]*72))
			for y := range 160 {
				c := imgcolor.RGBA{237, 240, 251, 255}
				if x%2 == 0 && y >= 80-peak && y <= 80+peak {
					c = imgcolor.RGBA{116, 71, 220, 255}
				}
				img.SetRGBA(x, y, c)
			}
		}
		return mediaJPEG(img)
	}
	if mediaType(name) == "image" {
		source := m.photo(ctx, in)
		if source == nil {
			return nil
		}
		if source.format != "" {
			return source.render(ctx, side)
		}
		return m.externalImage(ctx, in, source, side)
	}
	return m.externalImage(ctx, in, nil, side)
}

func (m *mediaService) externalImage(ctx context.Context, in photoInput, source *photoSource, side int) []byte {
	f := in.f
	if source != nil && m.exiftool != "" && in.size <= 256<<20 {
		for _, field := range []string{"-JpgFromRaw", "-PreviewImage", "-ThumbnailImage"} {
			src := mediaOutput(ctx, f, m.exiftool, 8*time.Second, 24<<20, "-config", "", "-b", field, "-")
			if result := resizePhoto(ctx, src, source.orientation, side); len(result) > 0 {
				return result
			}
		}
	}
	scale := fmt.Sprintf("scale=w='min(%d,iw)':h='min(%d,ih)':force_original_aspect_ratio=decrease", side, side)
	args := ffInput()
	args = append(args, "-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-dn", "-map_metadata", "-1",
		"-vf", scale, "-threads", "1", "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "pipe:1")
	return mediaOutput(ctx, f, m.ffmpeg, 15*time.Second, 6<<20, args...)
}

// Share a single native decode across the requested sizes. A usable
// embedded icon needs just the prefix, even when the grid is still cold.
type photoSource struct {
	file        *os.File
	size        int64
	head        []byte
	format      string
	orientation int
	image       image.Image
}

func openPhoto(ctx context.Context, f *os.File, name string, size int64) *photoSource {
	head := make([]byte, min(size, 512<<10))
	if _, err := f.ReadAt(head, 0); err != nil {
		return nil
	}
	var meta mediaMetadata
	parsePhoto(head, &meta)
	cfg, format, err := image.DecodeConfig(bytes.NewReader(head))
	if err != nil {
		if isRaw(name) {
			if raw := rawPhoto(ctx, f, size, head, meta.orientation); raw != nil {
				return raw
			}
		}
		// Keep EXIF orientation for formats handled by external tools.
		return &photoSource{orientation: meta.orientation}
	}
	if size > 64<<20 || !validPhotoSize(cfg) {
		return nil
	}
	return &photoSource{file: f, size: size, head: head, format: format, orientation: meta.orientation}
}

func (p *photoSource) render(ctx context.Context, side int) []byte {
	if ctx.Err() != nil {
		return nil
	}
	if side == viewerSide && p.format == "developed" {
		return p.head
	}
	if side == iconSide && p.format == "jpeg" {
		if icon := cameraIcon(photoProfile(p.head)); icon != nil {
			if data := resizePhoto(ctx, icon, p.orientation, side); len(data) > 0 {
				return data
			}
		}
	}
	if img := p.raster(ctx, side); img != nil {
		return mediaJPEG(img)
	}
	return nil
}

func (p *photoSource) raster(ctx context.Context, side int) *image.RGBA {
	if p.image == nil {
		// Validate exactly the bytes decoded, including after in-place edits.
		src := p.head
		if int64(len(src)) < p.size {
			src = make([]byte, p.size)
			if _, err := p.file.ReadAt(src, 0); err != nil {
				return nil
			}
		}
		p.image = decodePhoto(src)
	}
	return photoRaster(ctx, p.image, p.orientation, side)
}

func mediaJPEG(img image.Image) []byte {
	var out bytes.Buffer
	if jpeg.Encode(&out, img, &jpeg.Options{Quality: 87}) != nil {
		return nil
	}
	return out.Bytes()
}

func validPhotoSize(cfg image.Config) bool {
	return cfg.Width > 0 && cfg.Height > 0 && cfg.Width <= 32768 && cfg.Height <= 32768 &&
		int64(cfg.Width)*int64(cfg.Height) <= 48_000_000
}

func decodePhoto(data []byte) image.Image {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || !validPhotoSize(cfg) {
		return nil
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil || src.Bounds().Dx() != cfg.Width || src.Bounds().Dy() != cfg.Height {
		return nil
	}
	return src
}

// Resample onto an opaque background and apply EXIF rotation while writing
// the smaller output. Do not rotate a second full-size copy of the image.
func resizePhoto(ctx context.Context, data []byte, orientation, side int) []byte {
	if ctx.Err() != nil {
		return nil
	}
	return scalePhoto(ctx, decodePhoto(data), orientation, side)
}

func scalePhoto(ctx context.Context, src image.Image, orientation, side int) []byte {
	if img := photoRaster(ctx, src, orientation, side); img != nil {
		return mediaJPEG(img)
	}
	return nil
}

// Standard decoders provide the same premultiplied channels without
// boxing a color.Color for every sample. Keep support for other images.
func pixelReader(src image.Image) func(int, int) (uint32, uint32, uint32, uint32) {
	if direct, ok := src.(image.RGBA64Image); ok {
		return func(x, y int) (uint32, uint32, uint32, uint32) {
			return direct.RGBA64At(x, y).RGBA()
		}
	}
	return func(x, y int) (uint32, uint32, uint32, uint32) {
		return src.At(x, y).RGBA()
	}
}

func photoRaster(ctx context.Context, src image.Image, orientation, side int) *image.RGBA {
	if src == nil || ctx.Err() != nil {
		return nil
	}
	bounds := src.Bounds()
	at := pixelReader(src)
	sw, sh := bounds.Dx(), bounds.Dy()
	scale := max(sw, sh, side)
	w, h := max(1, sw*side/scale), max(1, sh*side/scale)
	out := image.Rect(0, 0, w, h)
	if orientation >= 5 && orientation <= 8 {
		out = image.Rect(0, 0, h, w)
	}
	dst := image.NewRGBA(out)
	// Average up to nine samples on small thumbnails, one on large previews.
	samples := 1
	if side <= 320 {
		samples = min(3, max(1, scale/side))
	}
	div := uint32(samples * samples * 257)
	for y := range h {
		if ctx.Err() != nil {
			return nil
		}
		for x := range w {
			var red, green, blue uint32
			for sy := range samples {
				py := (y*2*samples + 2*sy + 1) * sh / (h * 2 * samples)
				for sx := range samples {
					px := (x*2*samples + 2*sx + 1) * sw / (w * 2 * samples)
					r, g, b, a := at(px+bounds.Min.X, py+bounds.Min.Y)
					red += r + 65535 - a
					green += g + 65535 - a
					blue += b + 65535 - a
				}
			}
			u, v := x, y
			switch orientation {
			case 2:
				u = w - 1 - x
			case 3:
				u, v = w-1-x, h-1-y
			case 4:
				v = h - 1 - y
			case 5:
				u, v = y, x
			case 6:
				u, v = h-1-y, x
			case 7:
				u, v = h-1-y, w-1-x
			case 8:
				u, v = y, w-1-x
			}
			dst.SetRGBA(u, v, imgcolor.RGBA{uint8(red / div), uint8(green / div), uint8(blue / div), 255})
		}
	}
	return dst
}

type waveData struct {
	start, bytes    int64
	alignment, rate int
}

// PCM WAV is usable without an external decoder. Declared chunk sizes are
// offsets only, never allocation sizes.
func waveHeader(f *os.File) (waveData, bool) {
	var b [16]byte
	var wave waveData
	if _, err := f.ReadAt(b[:12], 0); err != nil || string(b[:4]) != "RIFF" || string(b[8:12]) != "WAVE" {
		return wave, false
	}
	le := binary.LittleEndian
	pos := int64(12)
	for range 64 {
		if _, err := f.ReadAt(b[:8], pos); err != nil {
			break
		}
		n := int64(le.Uint32(b[4:]))
		pos += 8
		switch string(b[:4]) {
		case "fmt ":
			if n < 16 {
				return wave, false
			}
			if _, err := f.ReadAt(b[:], pos); err != nil {
				return wave, false
			}
			channels := int(le.Uint16(b[2:]))
			wave.rate, wave.alignment = int(le.Uint32(b[4:])), int(le.Uint16(b[12:]))
			if le.Uint16(b[:]) != 1 || le.Uint16(b[14:]) != 16 || wave.rate < 1 || wave.rate > 768000 || channels < 1 || channels > 32 || wave.alignment != channels*2 {
				return wave, false
			}
		case "data":
			info, err := f.Stat()
			if err != nil || wave.alignment == 0 || n < int64(wave.alignment) || n > info.Size()-pos {
				return wave, false
			}
			wave.start, wave.bytes = pos, n
			return wave, true
		}
		pos += n + n%2
	}
	return wave, false
}

func (m *mediaService) peaks(ctx context.Context, f *os.File) []float64 {
	const buckets = 160
	peaks := make([]float64, buckets)
	if wave, ok := waveHeader(f); ok {
		buf := make([]byte, 8192)
		frames := wave.bytes / int64(wave.alignment)
		for i := range peaks {
			start := int64(i) * frames / buckets
			end := max(start+1, int64(i+1)*frames/buckets)
			b := buf[:min(int64(len(buf)), (end-start)*int64(wave.alignment))]
			if _, err := f.ReadAt(b, wave.start+start*int64(wave.alignment)); err != nil {
				return nil
			}
			for j := 0; j < len(b); j += 2 {
				x := float64(int16(binary.LittleEndian.Uint16(b[j:]))) / 32768
				peaks[i] = max(peaks[i], x, -x)
			}
		}
	} else {
		args := append(ffInput(), "-map", "0:a:0", "-vn", "-sn", "-dn", "-threads", "1", "-ac", "1", "-ar", "1000", "-f", "u8", "pipe:1")
		b := mediaOutput(ctx, f, m.ffmpeg, 30*time.Second, 16<<20, args...)
		if len(b) == 0 {
			return nil
		}
		for i, raw := range b {
			x := float64(int(raw)-128) / 128
			n := i * buckets / len(b)
			peaks[n] = max(peaks[n], x, -x)
		}
	}
	return peaks
}
