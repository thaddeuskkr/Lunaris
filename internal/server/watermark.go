package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"image"
	imgcolor "image/color"
	"image/draw"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/goregular"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
	_ "golang.org/x/image/webp"
)

// Only explicitly chosen credit text and fields can leave the server.
// Never derive a public credit from an account name, email or private path.
type watermark struct {
	Credit   string `json:"credit"`
	Position string `json:"position"`
	Camera   bool   `json:"camera"`
	Lens     bool   `json:"lens"`
	Exposure bool   `json:"exposure"`
	Date     bool   `json:"date"`
	Opacity  int    `json:"opacity"`
}

func defaultWatermark() watermark {
	return watermark{Credit: "Preview", Position: "bottom-right", Opacity: 85}
}
func (w watermark) encode() string {
	w.Credit = displayText(w.Credit, 80)
	require(slices.Contains([]string{"top-left", "top-right", "center", "bottom-left", "bottom-right"}, w.Position), 400, "Choose a watermark position")
	require(w.Opacity >= 35 && w.Opacity <= 100, 400, "Choose a watermark opacity between 35 and 100%")
	return jsonText(w)
}

func decodeWatermark(raw string) watermark {
	if raw == "" {
		return defaultWatermark()
	}
	var w watermark
	check(json.Unmarshal([]byte(raw), &w))
	return w
}

func (s *Server) watermarkDefaults(uid, fid string) (watermark, bool) {
	var raw string
	if fid != "" {
		err := s.db.QueryRow("SELECT value FROM folder_watermarks WHERE uid=? AND fid=?", uid, fid).Scan(&raw)
		if err == nil {
			return decodeWatermark(raw), true
		}
		if err != sql.ErrNoRows {
			check(err)
		}
	}
	if err := s.db.QueryRow("SELECT value FROM preferences WHERE uid=? AND kind='watermark'", uid).Scan(&raw); err != sql.ErrNoRows {
		check(err)
	}
	return decodeWatermark(raw), false
}

func (s *Server) watermarkSettings(w http.ResponseWriter, r *http.Request, u user) {
	fid := r.URL.Query().Get("folder")
	if fid != "" {
		_, _, st := s.linkedItem(u, fid, List|Read|Share)
		require(st.IsDir(), 400, "Choose a folder")
	}
	mark, folder := s.watermarkDefaults(u.ID, fid)
	respond(w, object{"watermark": mark, "folder": folder})
}

// Snapshot settings when publishing so changing a personal default cannot
// disclose new camera details or new attribution on existing links.
func saveWatermark(t *sql.Tx, id, uid, fid string, mark *watermark, folder string, canRemember bool) {
	if mark != nil {
		raw := mark.encode()
		run(t, "INSERT OR REPLACE INTO share_watermarks(share,value) VALUES(?,?)", id, raw)
	}
	if folder != "" {
		require(canRemember && mark != nil, 400, "Choose a folder link and a watermark")
		switch folder {
		case "save":
			run(t, "INSERT OR REPLACE INTO folder_watermarks(uid,fid,value) VALUES(?,?,?)", uid, fid, mark.encode())
		case "reset":
			run(t, "DELETE FROM folder_watermarks WHERE uid=? AND fid=?", uid, fid)
		default:
			fail(400, "Invalid folder watermark action")
		}
	}
}

func (w watermark) lines(m mediaMetadata) []string {
	var lines []string
	if w.Credit != "" {
		lines = append(lines, w.Credit)
	}
	if w.Camera && m.Camera != "" {
		lines = append(lines, m.Camera)
	}
	if w.Lens && m.Lens != "" {
		lines = append(lines, m.Lens)
	}
	if w.Exposure {
		iso := ""
		if m.ISO > 0 {
			iso = "ISO " + strconv.Itoa(m.ISO)
		}
		if parts := strings.Fields(strings.Join([]string{m.FocalLength, m.Aperture, m.Shutter, iso}, " ")); len(parts) > 0 {
			lines = append(lines, strings.Join(parts, " "))
		}
	}
	if w.Date && len(m.Captured) >= 10 {
		lines = append(lines, m.Captured[:10])
	}
	if len(lines) == 0 {
		return []string{"Preview"}
	}
	return lines
}

var markFont, markFontError = opentype.Parse(goregular.TTF)

// Truncation removes at least one rune before replacing the new last
// rune with an ellipsis. Measure each eligible prefix once, including
// kerning, without assuming that adding a glyph always increases width.
func fitWatermarkLine(d *font.Drawer, line string, limit int) (string, int) {
	width := d.MeasureString(line).Ceil()
	if width <= limit {
		return line, width
	}
	chars := []rune(line)
	if len(chars) < 2 {
		return line, width
	}
	ellipsis := d.MeasureString("…")
	end, width := 0, ellipsis.Ceil()
	var prefix fixed.Int26_6
	for i, c := range chars[:len(chars)-2] {
		if i > 0 {
			prefix += d.Face.Kern(chars[i-1], c)
		}
		advance, _ := d.Face.GlyphAdvance(c)
		prefix += advance
		if w := (prefix + d.Face.Kern(c, '…') + ellipsis).Ceil(); w <= limit {
			end, width = i+1, w
		}
	}
	return string(chars[:end]) + "…", width
}

// Each render has a private face. Keep type legible on light and dark
// backgrounds, including portrait images and unusually long lens names.
func (w watermark) draw(img *image.RGBA, meta mediaMetadata) {
	check(markFontError)
	width, height := img.Rect.Dx(), img.Rect.Dy()
	lines := w.lines(meta)
	px := max(1, min(max(10, width/32), height/(len(lines)*2+2), width/6))
	face, err := opentype.NewFace(markFont, &opentype.FaceOptions{Size: float64(px), DPI: 72})
	check(err)
	defer face.Close()
	d := font.Drawer{Dst: img, Face: face}
	pad := px / 2
	margin := min(px, width/12, height/12)
	lineHeight := max(1, px*4/3)
	longest := 0
	widths := make([]int, len(lines))
	for i, line := range lines {
		lines[i], widths[i] = fitWatermarkLine(&d, line, width-2*(margin+pad))
		longest = max(longest, widths[i])
	}
	bw, bh := longest+2*pad, lineHeight*len(lines)+2*pad
	x, y := margin, margin
	if strings.HasSuffix(w.Position, "right") {
		x = width - margin - bw
	}
	if strings.HasPrefix(w.Position, "bottom") {
		y = height - margin - bh
	}
	if w.Position == "center" {
		x, y = (width-bw)/2, (height-bh)/2
	}
	alpha := uint8(w.Opacity * 255 / 100)
	draw.Draw(img, image.Rect(x, y, x+bw, y+bh), image.NewUniform(imgcolor.NRGBA{A: alpha / 2}), image.Point{}, draw.Over)
	d.Src = image.NewUniform(imgcolor.NRGBA{R: 255, G: 255, B: 255, A: alpha})
	for i, line := range lines {
		left := x + pad
		if strings.HasSuffix(w.Position, "right") {
			left += longest - widths[i]
		}
		if w.Position == "center" {
			left += (longest - widths[i]) / 2
		}
		d.Dot = fixed.P(left, y+pad+i*lineHeight+px)
		d.DrawString(line)
	}
}

func (s *Server) protectedImage(ctx context.Context, in photoInput, w watermark) []byte {
	const side = viewerSide
	source := s.media.photo(ctx, in)
	if source == nil {
		return nil
	}
	var img *image.RGBA
	if source.format != "" {
		img = source.raster(ctx, side)
	} else {
		// External image decoding also goes through a bounded native re-encode.
		data := s.media.externalImage(ctx, in, source, side)
		if len(data) == 0 {
			return nil
		}
		img = photoRaster(ctx, decodePhoto(data), 0, side)
	}
	if img == nil || ctx.Err() != nil {
		return nil
	}
	var meta mediaMetadata
	if w.Camera || w.Lens || w.Exposure || w.Date {
		raw, _ := s.indexMedia(ctx, in.f, in.name)
		check(json.Unmarshal([]byte(raw), &meta))
	}
	w.draw(img, meta)
	return mediaJPEG(img)
}
