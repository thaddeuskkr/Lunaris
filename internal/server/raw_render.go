package server

import (
	"bytes"
	"context"
	"image"
	imgcolor "image/color"
	"image/jpeg"
	"io"
	"os"
	"runtime/debug"
	"strconv"
	"time"

	libraw "github.com/ssssota/go-libraw"
)

const viewerSide = 1920

// RenderRaw is the isolated decoder entry point. The parent supplies only a
// previously opened regular file on stdin, never a volume path, and consumes
// only a bounded metadata-free JPEG. No database, settings or volumes open here.
func RenderRaw(args ...string) error {
	limit := defaultRawMiB
	if len(args) > 0 {
		n, err := strconv.Atoi(args[0])
		if len(args) != 1 || err != nil || n < 1 || n > maxRawMiB {
			return os.ErrInvalid
		}
		limit = n
	}
	st, err := os.Stdin.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() <= 0 || st.Size() > int64(limit)<<20 {
		return os.ErrInvalid
	}
	debug.SetMemoryLimit(320 << 20)
	data := make([]byte, st.Size())
	if _, err = io.ReadFull(os.Stdin, data); err != nil {
		return err
	}
	// Reserve virtual address space up front to avoid copying the entire
	// decoder heap as it grows. Each child exits after a single image.
	if err = libraw.InitWith(libraw.Options{MemoryReserveBytes: 640 << 20, MaxMemoryBytes: 640 << 20}); err != nil {
		return err
	}
	raw, err := libraw.Decode(data, &libraw.DecodeOptions{
		OutputBits: 8, HalfSize: true, UseCameraWhiteBalance: true,
	})
	if err != nil {
		return err
	}
	if raw.Bits != 8 || (raw.Colors != 1 && raw.Colors != 3) ||
		!validPhotoSize(image.Config{Width: int(raw.Width), Height: int(raw.Height)}) ||
		int64(raw.Width)*int64(raw.Height)*int64(raw.Colors) != int64(len(raw.Pix)) {
		return os.ErrInvalid
	}
	// LibRaw has already applied the camera orientation and colour conversion.
	img := photoRaster(context.Background(), sensorPixels{raw}, 1, viewerSide)
	return jpeg.Encode(os.Stdout, img, &jpeg.Options{Quality: 87})
}

// Adapt LibRaw's packed RGB/grayscale buffer without another sensor-sized copy.
type sensorPixels struct{ *libraw.Image }

func (p sensorPixels) Bounds() image.Rectangle    { return image.Rect(0, 0, int(p.Width), int(p.Height)) }
func (p sensorPixels) ColorModel() imgcolor.Model { return imgcolor.RGBAModel }
func (p sensorPixels) At(x, y int) imgcolor.Color {
	i := y*int(p.Width) + x
	if p.Colors == 1 {
		v := p.Pix[i]
		return imgcolor.RGBA{v, v, v, 255}
	}
	rgb := p.Pix[3*i:]
	return imgcolor.RGBA{rgb[0], rgb[1], rgb[2], 255}
}

// Bind the cache key to the same volume path and open-file identity used by
// the requester. In particular, a public share may use a different display name.
type photoInput struct {
	f                   *os.File
	name                string
	size                int64
	viewerKey, identity string
	root                *os.Root
	path                string
	generation          uint64
	background          bool
	limits              RawPreviewSettings
}

func (m *mediaService) photoInput(f *os.File, name string, st os.FileInfo, vid string, root *os.Root, path string) photoInput {
	in := photoInput{f: f, name: name, size: st.Size()}
	if isRaw(name) {
		in.identity = mediaIdentity(st)
		in.viewerKey = thumbnailKey(vid, path, in.identity, viewerSide)
		in.root, in.path = root, path
		if m.disk != nil {
			in.generation = m.disk.generation.Load()
		}
	}
	return in
}

// Recheck after admission. Another size or guest may already have
// developed this file while we waited for its viewer key.
func (m *mediaService) photo(ctx context.Context, in photoInput) *photoSource {
	if in.viewerKey == "" {
		return openPhoto(ctx, in.f, in.name, in.size)
	}
	if !in.background {
		if data := m.cached(in.viewerKey); data != nil {
			return developedPhoto(data)
		}
	}
	if data := m.disk.read(in.viewerKey); data != nil {
		return developedPhoto(data)
	}
	src := openPhoto(ctx, in.f, in.name, in.size)
	if src == nil || src.format != "" || ctx.Err() != nil || in.size <= 0 || in.size > int64(in.limits.MaxFileMiB)<<20 {
		return src
	}
	// Decode only when the fast native reader found no usable camera JPEG.
	exe, err := os.Executable()
	if err != nil {
		return src
	}
	if in.background {
		c := m.disk
		c.mu.Lock()
		if c.generation.Load() != in.generation || !c.writable() {
			c.mu.Unlock()
			return nil
		}
		c.mu.Unlock()
	}
	data := mediaOutput(ctx, in.f, exe, time.Duration(in.limits.TimeoutSeconds)*time.Second, maxRawPreview, "raw-preview", strconv.Itoa(in.limits.MaxFileMiB))
	if len(data) == 0 || ctx.Err() != nil {
		return src
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || !validPhotoSize(cfg) || max(cfg.Width, cfg.Height) > viewerSide {
		return src
	}
	after, err := sharedFile(in.root, in.path)
	if err != nil || after == nil || mediaIdentity(after) != in.identity {
		return nil
	}
	if !in.background {
		m.remember(in.viewerKey, data, m.disk, in.generation)
	}
	m.disk.store(in.viewerKey, data, in.background, in.generation)
	return developedPhoto(data)
}

func developedPhoto(data []byte) *photoSource {
	return &photoSource{format: "developed", head: data, size: int64(len(data))}
}
