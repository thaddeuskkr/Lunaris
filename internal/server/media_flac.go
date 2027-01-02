package server

import (
	"bytes"
	"encoding/binary"
	"io"
	"strings"
)

// The index only needs a pointer to a picture. Read its pixels on a
// thumbnail miss, never while indexing or serializing metadata.
type flacPicture struct {
	offset int64
	size   int
	front  bool
}

func (pic flacPicture) read(f io.ReaderAt) []byte {
	if pic.size == 0 {
		return nil
	}
	data := make([]byte, pic.size)
	if _, err := f.ReadAt(data, pic.offset); err != nil {
		return nil
	}
	return data
}

// FLAC metadata blocks use 24-bit lengths. Skip padding and pictures by
// offset, and bound both the number of blocks and the comment allocation.
func readFLAC(f io.ReaderAt, meta *mediaMetadata) (picture flacPicture) {
	var head [4]byte
	if _, err := f.ReadAt(head[:], 0); err != nil || string(head[:]) != "fLaC" {
		return
	}
	offset := int64(4)
	comments := false
	for range 128 {
		if _, err := f.ReadAt(head[:], offset); err != nil {
			return
		}
		offset += 4
		size := int64(binary.BigEndian.Uint32(head[:]) & 0xffffff)
		block := io.NewSectionReader(f, offset, size)
		switch head[0] & 0x7f {
		case 0: // STREAMINFO
			if meta == nil {
				break
			}
			var audio [8]byte
			if _, err := block.ReadAt(audio[:], 10); size == 34 && err == nil {
				packed := binary.BigEndian.Uint64(audio[:])
				if rate := packed >> 44; rate != 0 {
					meta.Codec = "flac"
					meta.Duration = float64(packed&((1<<36)-1)) / float64(rate)
				}
			}
		case 4: // VORBIS_COMMENT
			if meta != nil && !comments {
				comments = true
				data, _ := io.ReadAll(io.LimitReader(block, 256<<10))
				meta.flacTags(data)
			}
		case 6: // PICTURE
			if !picture.front {
				if pic := readPicture(block, offset); pic.size > 0 && (pic.front || picture.size == 0) {
					picture = pic
					if meta == nil && pic.front {
						return
					}
				}
			}
		}
		if head[0]&0x80 != 0 {
			break
		}
		offset += size
	}
	return
}

func readPicture(block *io.SectionReader, offset int64) flacPicture {
	// Ignore linked pictures (MIME "-->"). Never follow embedded URLs.
	var header [8]byte
	if _, err := io.ReadFull(block, header[:]); err != nil {
		return flacPicture{}
	}
	be := binary.BigEndian
	kind, mime := be.Uint32(header[:]), be.Uint32(header[4:])
	if mime == 3 || mime > 256 || kind == 1 || kind == 2 {
		return flacPicture{}
	}
	if _, err := block.ReadAt(header[:4], 8+int64(mime)); err != nil {
		return flacPicture{}
	}
	// Skip the description, width, height, colour depth and palette count.
	start := 12 + int64(mime) + int64(be.Uint32(header[:4])) + 16
	if _, err := block.ReadAt(header[:4], start); err != nil {
		return flacPicture{}
	}
	size := int64(be.Uint32(header[:4]))
	if size == 0 || start+4+size > block.Size() {
		return flacPicture{}
	}
	return flacPicture{offset + start + 4, int(size), kind == 3}
}

func (m *mediaMetadata) flacTags(data []byte) {
	// Vorbis strings, unlike the surrounding FLAC blocks, are little-endian.
	field := func() []byte {
		if len(data) < 4 {
			return nil
		}
		n := int64(binary.LittleEndian.Uint32(data))
		if n > int64(len(data)-4) {
			return nil
		}
		value := data[4 : 4+n]
		data = data[4+n:]
		return value
	}
	if field() == nil || len(data) < 4 {
		return
	}
	count := binary.LittleEndian.Uint32(data)
	data = data[4:]
	for range min(count, 4096) {
		tag := field()
		if tag == nil {
			return
		}
		key, val, ok := bytes.Cut(tag, []byte("="))
		if !ok {
			continue
		}
		switch strings.ToLower(string(key)) {
		case "title":
			m.Title = cleanMediaTag(string(val))
		case "artist":
			m.Artist = cleanMediaTag(string(val))
		case "album":
			m.Album = cleanMediaTag(string(val))
		}
	}
}
