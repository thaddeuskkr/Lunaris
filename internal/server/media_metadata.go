package server

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/png"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

// Deliberate allow-list. GPS, camera serials, user comments, private tags,
// filesystem names and arbitrary embedded markup never enter the media index.
type mediaMetadata struct {
	Keywords    []string `json:"keywords,omitempty"`
	Width       int      `json:"width,omitempty"`
	Height      int      `json:"height,omitempty"`
	Camera      string   `json:"camera,omitempty"`
	Lens        string   `json:"lens,omitempty"`
	Aperture    string   `json:"aperture,omitempty"`
	ISO         int      `json:"iso,omitempty"`
	Shutter     string   `json:"shutter,omitempty"`
	FocalLength string   `json:"focalLength,omitempty"`
	Captured    string   `json:"captured,omitempty"`
	Duration    float64  `json:"duration,omitempty"`
	Codec       string   `json:"codec,omitempty"`
	Title       string   `json:"title,omitempty"`
	Album       string   `json:"album,omitempty"`
	Artist      string   `json:"artist,omitempty"`
	Cover       *bool    `json:"cover,omitempty"`
	orientation int
}

func cleanMediaTag(value string) string {
	var b strings.Builder
	for _, c := range value {
		if b.Len() >= 512 || c == 0 {
			break
		}
		if !unicode.IsControl(c) && !unicode.In(c, unicode.Cf) {
			b.WriteRune(c)
		}
	}
	return strings.TrimSpace(b.String())
}

func (m *mediaMetadata) photo(makeName, model, lens, date string, aperture, shutter, focal float64, iso int) {
	makeName, model = cleanMediaTag(makeName), cleanMediaTag(model)
	if !strings.HasPrefix(strings.ToLower(model), strings.ToLower(makeName)) {
		model = strings.TrimSpace(makeName + " " + model)
	}
	m.Camera, m.Lens, m.ISO = model, cleanMediaTag(lens), iso
	if aperture > 0 {
		m.Aperture = fmt.Sprintf("f/%.3g", aperture)
	}
	if shutter > 0 {
		m.Shutter = fmt.Sprintf("%.3g s", shutter)
		if shutter < 0.5 {
			m.Shutter = fmt.Sprintf("1/%.0f s", 1/shutter)
		}
	}
	if focal > 0 {
		m.FocalLength = fmt.Sprintf("%.4g mm", focal)
	}
	if t, err := time.Parse("2006:01:02 15:04:05", date); err == nil {
		// Camera wall-clock time. Never attach an invented timezone.
		m.Captured = t.Format("2006-01-02T15:04:05")
	}
}

const photoHeaderSize = 512 << 10

var photoHeaders = sync.Pool{New: func() any { return new([photoHeaderSize]byte) }}

// The index reads many prefixes in succession. Parsers copy the selected
// metadata and must only see the bytes read from this file.
func (m *mediaMetadata) readPhotoHeader(f *os.File) string {
	buf := photoHeaders.Get().(*[photoHeaderSize]byte)
	defer photoHeaders.Put(buf)
	n, _ := f.ReadAt(buf[:], 0)
	head := buf[:n:n]
	cfg, format, err := image.DecodeConfig(bytes.NewReader(head))
	if err == nil {
		m.Width, m.Height, m.Codec = cfg.Width, cfg.Height, format
	}
	parsePhoto(head, m)
	m.jpegKeywords(head)
	return format
}

// Called by the index worker after hashing, or on demand before the worker
// reaches a file. Native parsing uses bounded header reads.
func (s *Server) indexMedia(ctx context.Context, f *os.File, name string) (string, string) {
	var m mediaMetadata
	switch kind := mediaType(name); kind {
	case "image":
		if m.readPhotoHeader(f) == "" {
			s.media.cameraProbe(ctx, f, &m)
			if m.Width == 0 {
				s.media.probe(ctx, f, &m)
			}
		}
		if m.orientation >= 5 && m.orientation <= 8 {
			m.Width, m.Height = m.Height, m.Width
		}
	case "audio", "video":
		if kind == "audio" {
			m.Cover = new(bool)
			if pic := readFLAC(f, &m); m.Codec == "flac" {
				*m.Cover = pic.size != 0
				break
			}
		}
		if wave, ok := waveHeader(f); ok {
			m.Codec = "PCM"
			m.Duration = float64(wave.bytes) / float64(wave.rate*wave.alignment)
		}
		s.media.probe(ctx, f, &m)
	default:
		return "{}", ""
	}
	data, err := json.Marshal(m)
	if err != nil {
		return "{}", ""
	}
	tags := []string{m.Camera, m.Lens, m.Aperture, m.Shutter, m.FocalLength, m.Captured, m.Title, m.Artist, m.Album, m.Codec}
	tags = append(tags, m.Keywords...)
	if m.ISO > 0 {
		tags = append(tags, "ISO "+strconv.Itoa(m.ISO))
	}
	if m.Width > 0 && m.Height > 0 {
		tags = append(tags, fmt.Sprintf("%dx%d", m.Width, m.Height))
	}
	return string(data), strings.ToLower(strings.Join(strings.Fields(strings.Join(tags, " ")), " "))
}

// Return only the APP1 profile. Do not scan compressed image data for tags.
func photoProfile(data []byte) []byte {
	if !bytes.HasPrefix(data, []byte{0xff, 0xd8}) {
		return data
	}
	for i := 2; i+4 <= len(data) && data[i] == 0xff; {
		marker := data[i+1]
		if marker == 0xda || marker == 0xd9 {
			break
		}
		length := int(binary.BigEndian.Uint16(data[i+2:]))
		if length < 2 || i+2+length > len(data) {
			break
		}
		block := data[i+4 : i+2+length]
		if marker == 0xe1 && bytes.HasPrefix(block, []byte("Exif\x00\x00")) {
			return block[6:]
		}
		i += 2 + length
	}
	return nil
}

func photoOrder(tiff []byte) binary.ByteOrder {
	if len(tiff) < 8 {
		return nil
	}
	switch string(tiff[:4]) {
	case "II*\x00":
		return binary.LittleEndian
	case "MM\x00*":
		return binary.BigEndian
	}
	return nil
}

// The EXIF fields needed here use only the first TIFF directory and its
// immediate EXIF child. No recursive traversal or allocation by embedded size.
func parsePhoto(data []byte, m *mediaMetadata) {
	tiff := photoProfile(data)
	bo := photoOrder(tiff)
	if bo == nil {
		return
	}
	var makeName, model, lens, date string
	var aperture, shutter, focal float64
	var iso int
	offset := bo.Uint32(tiff[4:])
	for level := 0; level < 2 && offset >= 8 && uint64(offset)+2 <= uint64(len(tiff)); level++ {
		dir := tiff[offset:]
		offset = 0
		n := min(int(bo.Uint16(dir)), 512, (len(dir)-2)/12)
		for i := 0; i < n; i++ {
			entry := dir[2+i*12 : 2+(i+1)*12]
			tag, typ, count := bo.Uint16(entry), bo.Uint16(entry[2:]), bo.Uint32(entry[4:])
			field := entry[8:12]
			var number uint32
			var text string
			var fraction float64
			switch {
			case typ == 2 && count > 0 && count <= 512:
				if count > 4 {
					at := bo.Uint32(field)
					if uint64(at)+uint64(count) > uint64(len(tiff)) {
						continue
					}
					field = tiff[at : at+count]
				}
				text = cleanMediaTag(string(field[:count]))
			case typ == 3 && count == 1:
				number = uint32(bo.Uint16(field))
			case typ == 4 && count == 1:
				number = bo.Uint32(field)
			case typ == 5 && count == 1:
				at := bo.Uint32(field)
				if uint64(at)+8 > uint64(len(tiff)) {
					continue
				}
				if denom := bo.Uint32(tiff[at+4:]); denom != 0 {
					fraction = float64(bo.Uint32(tiff[at:])) / float64(denom)
				}
			default:
				continue
			}
			switch tag {
			case 0x010f:
				makeName = text
			case 0x0110:
				model = text
			case 0x0112:
				m.orientation = int(number)
			case 0x8769:
				offset = number
			case 0x829a:
				shutter = fraction
			case 0x829d:
				aperture = fraction
			case 0x8827:
				iso = int(number)
			case 0x9003:
				date = text
			case 0x920a:
				focal = fraction
			case 0xa434:
				lens = text
			case 0xa002:
				if m.Width == 0 && number <= math.MaxInt32 {
					m.Width = int(number)
				}
			case 0xa003:
				if m.Height == 0 && number <= math.MaxInt32 {
					m.Height = int(number)
				}
			}
		}
	}
	m.photo(makeName, model, lens, date, aperture, shutter, focal, iso)
}
