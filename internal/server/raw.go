package server

import (
	"bytes"
	"context"
	"encoding/binary"
	"image/jpeg"
	"io"
	"os"
	"slices"
)

// A camera RAW often contains multiple display JPEGs, including a tiny
// thumbnail, an editor preview and the full camera rendition. Follow the
// TIFF/EP offsets even when the preview is beyond the EXIF prefix. Keep
// the number of directory reads, candidate probes and decode attempts bounded.
func rawOffsets(f *os.File, head []byte, size int64) []int64 {
	var offsets []int64
	add := func(offset uint32) {
		if offset > 0 && int64(offset)+4 < size && !slices.Contains(offsets, int64(offset)) && len(offsets) < 32 {
			offsets = append(offsets, int64(offset))
		}
	}
	if len(head) >= 92 && bytes.HasPrefix(head, []byte("FUJIFILMCCD-RAW")) {
		add(binary.BigEndian.Uint32(head[84:]))
	}
	if bo := photoOrder(head); bo != nil {
		dirs := []uint32{bo.Uint32(head[4:])}
		push := func(offset uint32) {
			if offset >= 8 && int64(offset) < size && len(dirs) < 24 && !slices.Contains(dirs, offset) {
				dirs = append(dirs, offset)
			}
		}
		var buf [2 + 512*12 + 4]byte
		for i := 0; i < len(dirs); i++ {
			n, _ := f.ReadAt(buf[:], int64(dirs[i]))
			if n < 6 {
				continue
			}
			end := 2 + 12*int(bo.Uint16(buf[:]))
			if end+4 > n {
				continue
			}
			push(bo.Uint32(buf[end:]))
			for pos := 2; pos < end; pos += 12 {
				e := buf[pos : pos+12]
				if bo.Uint16(e[2:]) != 4 {
					continue
				}
				count, val := bo.Uint32(e[4:]), bo.Uint32(e[8:])
				switch bo.Uint16(e) {
				case 0x201, 0x111: // JPEGInterchangeFormat or single strip
					if count == 1 {
						add(val)
					}
				case 0x14a: // SubIFDs
					if count == 1 {
						push(val)
					} else if count > 1 && count <= 16 {
						var subs [64]byte
						if _, err := f.ReadAt(subs[:count*4], int64(val)); err == nil {
							for j := uint32(0); j < count; j++ {
								push(bo.Uint32(subs[j*4:]))
							}
						}
					}
				}
			}
		}
	}
	return offsets
}

func rawPhoto(ctx context.Context, f *os.File, size int64, head []byte, orientation int) *photoSource {
	type candidate struct {
		offset int64
		pixels int
	}
	var previews []candidate
	offsets := rawOffsets(f, head, size)
	// CR3 boxes and vendor-specific MakerNotes also carry JPEGs. Probe
	// only a bounded prefix, never load a whole sensor file into memory.
	scan := head
	if size > int64(len(head)) && len(offsets) == 0 {
		scan = make([]byte, min(size, 8<<20))
		if _, err := f.ReadAt(scan, 0); err != nil {
			return nil
		}
	}
	for from := 0; from < len(scan) && len(offsets) < 32; {
		i := bytes.Index(scan[from:], []byte{0xff, 0xd8, 0xff})
		if i < 0 {
			break
		}
		at := int64(from + i)
		if !slices.Contains(offsets, at) {
			offsets = append(offsets, at)
		}
		from += i + 3
	}
	for _, off := range offsets {
		if ctx.Err() != nil {
			return nil
		}
		cfg, err := jpeg.DecodeConfig(io.NewSectionReader(f, off, min(size-off, 512<<10)))
		if err == nil && validPhotoSize(cfg) {
			previews = append(previews, candidate{off, cfg.Width * cfg.Height})
		}
	}
	slices.SortStableFunc(previews, func(a, b candidate) int { return b.pixels - a.pixels })
	for _, p := range previews[:min(len(previews), 3)] {
		if ctx.Err() != nil {
			return nil
		}
		length := min(size-p.offset, 32<<20)
		// Pin the header that determined the allocation. Read the remaining
		// JPEG on demand so a small preview does not copy 32 MiB of sensor data.
		header := make([]byte, min(length, 512<<10))
		if _, err := f.ReadAt(header, p.offset); err != nil {
			continue
		}
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(header))
		if err != nil || !validPhotoSize(cfg) {
			continue
		}
		end := int64(len(header))
		src := io.MultiReader(bytes.NewReader(header), io.NewSectionReader(f, p.offset+end, length-end))
		if img, err := jpeg.Decode(archiveReader{ctx, src}); err == nil && img.Bounds().Dx() == cfg.Width && img.Bounds().Dy() == cfg.Height {
			if orientation == 0 {
				var meta mediaMetadata
				parsePhoto(header, &meta)
				orientation = meta.orientation
			}
			return &photoSource{format: "raw", orientation: orientation, image: img}
		}
	}
	return nil
}
