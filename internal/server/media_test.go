package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/jpeg"
	"io"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Synthetic TIFF directories used inside both a JPEG APP1 segment and a
// TIFF-based RAW container with an embedded thumbnail.
func cameraSample(raw bool) []byte {
	photo := mediaJPEG(image.NewRGBA(image.Rect(0, 0, 640, 480)))
	tiff := make([]byte, 512)
	copy(tiff, "II*\x00\x08")
	le := binary.LittleEndian
	entry := func(pos int, tag, typ uint16, count, value uint32) {
		le.PutUint16(tiff[pos:], tag)
		le.PutUint16(tiff[pos+2:], typ)
		le.PutUint32(tiff[pos+4:], count)
		le.PutUint32(tiff[pos+8:], value)
	}
	le.PutUint16(tiff[8:], 4)
	entry(10, 0x10f, 2, 6, 240)
	entry(22, 0x110, 2, 7, 250)
	entry(34, 0x112, 3, 1, 6)
	entry(46, 0x8769, 4, 1, 70)
	le.PutUint16(tiff[70:], 6)
	entry(72, 0x829a, 5, 1, 280)
	entry(84, 0x829d, 5, 1, 288)
	entry(96, 0x8827, 3, 1, 125)
	entry(108, 0x9003, 2, 20, 300)
	entry(120, 0x920a, 5, 1, 320)
	entry(132, 0xa434, 2, 8, 330)
	copy(tiff[240:], "Canon")
	copy(tiff[250:], "EOS R6")
	copy(tiff[280:], "\x01\x00\x00\x00\xfa\x00\x00\x00\x1c\x00\x00\x00\x0a")
	copy(tiff[300:], "2026:06:15 15:56:32")
	copy(tiff[320:], "\x32\x00\x00\x00\x01")
	copy(tiff[330:], "RF 50mm")
	if raw {
		le.PutUint32(tiff[58:], 160)
		le.PutUint16(tiff[160:], 3)
		entry(162, 0x103, 3, 1, 6)
		entry(174, 0x201, 4, 1, 512)
		entry(186, 0x202, 4, 1, uint32(len(photo)))
		return append(tiff, photo...)
	}
	header := []byte("\xff\xd8\xff\xe1\x02\x08Exif\x00\x00")
	return append(append(header, tiff...), photo[2:]...)
}

func sampleWAV() []byte {
	b := make([]byte, 44+16000)
	copy(b, "RIFF\x00\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00")
	le := binary.LittleEndian
	le.PutUint32(b[4:], uint32(len(b)-8))
	le.PutUint32(b[24:], 8000)
	le.PutUint32(b[28:], 16000)
	le.PutUint16(b[32:], 2)
	le.PutUint16(b[34:], 16)
	copy(b[36:], "data")
	le.PutUint32(b[40:], 16000)
	for i := range 8000 {
		le.PutUint16(b[44+i*2:], uint16((i%100)*330))
	}
	return b
}

func mediaFile(f *fixture, name string, data []byte) string {
	if data != nil {
		check(os.WriteFile(f.file(name), data, 0600))
	}
	var id string
	f.s.tx(func(t *sql.Tx) { id = fileID(t, f.vid, name) })
	return "files/" + id
}

func TestMedia(t *testing.T) {
	t.Setenv("LUNARIS_MEDIA_TOOLS", "")
	f := setup(t)
	check(os.Mkdir(f.file("Album"), 0700))
	folder := mediaFile(f, "Album", nil)
	photo := mediaFile(f, "Album/one.jpg", cameraSample(false))
	var info mediaMetadata
	check(json.Unmarshal(f.call("GET", photo+"/metadata", nil, 200).Body.Bytes(), &info))
	if info.Camera != "Canon EOS R6" || info.Width != 480 || info.Height != 640 || info.ISO != 125 || info.Aperture != "f/2.8" || info.Shutter != "1/250 s" || info.FocalLength != "50 mm" || info.Lens != "RF 50mm" || info.Captured != "2026-06-15T15:56:32" {
		t.Fatalf("EXIF %+v", info)
	}
	checkPhoto := func(endpoint string, w, h int) {
		t.Helper()
		r := f.call("GET", endpoint, nil, 200)
		cfg, e := jpeg.DecodeConfig(r.Body)
		if e != nil || cfg.Width != w || cfg.Height != h || r.Header().Get("Content-Type") != "image/jpeg" {
			t.Fatalf("bad preview %s, got %v %v", endpoint, cfg, e)
		}
	}
	checkPhoto(photo+"/thumbnail", 240, 320)
	checkPhoto(photo+"/thumbnail?large=1", 480, 640)
	f.call("GET", folder+"/thumbnail", nil, 415)
	f.call("GET", folder+"/thumbnail?optional=1", nil, 204)
	f.call("GET", folder+"/metadata", nil, 415)
	f.call("POST", "index", object{"volume": f.vid}, 200)
	waitForIndex(f, "SELECT 1 FROM file_index WHERE vid=? AND path='Album/one.jpg' AND tags LIKE '%canon eos r6%'", f.vid)
	var results struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=Album&tags=canon+125&taken=2026-06-15", nil, 200).Body.Bytes(), &results))
	if len(results.Items) != 1 || results.Items[0].Name != "one.jpg" {
		t.Fatal("no metadata match", results)
	}
	f.restart()
	f.call("GET", folder+"/thumbnail?optional=1", nil, 204)
	check(os.WriteFile(f.file("Album/one.jpg"), mediaJPEG(image.NewRGBA(image.Rect(0, 0, 88, 34))), 0600))
	checkPhoto(photo+"/thumbnail", 88, 34)

	wav := mediaFile(f, "sound.wav", sampleWAV())
	checkPhoto(wav+"/thumbnail", 320, 160)
	if !strings.Contains(f.call("GET", wav+"/metadata", nil, 200).Body.String(), `"duration":1`) {
		t.Fatal("missing audio duration")
	}
	var signal struct{ Peaks []float64 }
	check(json.Unmarshal(f.call("GET", wav+"/waveform", nil, 200).Body.Bytes(), &signal))
	if len(signal.Peaks) != 160 || signal.Peaks[0] < .4 || signal.Peaks[1] < .9 {
		t.Fatal("bad waveform", signal)
	}
	f.call("GET", wav+"/stream", nil, 415)
	f.call("GET", photo+"/waveform", nil, 415)
	bad := mediaFile(f, "broken.nef", []byte("not raw data"))
	f.call("GET", bad+"/thumbnail", nil, 415)
	f.call("GET", bad+"/thumbnail?optional=1", nil, 204)
	uid := f.post("admin/user", object{"name": "viewer", "password": "test member password"})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List}, 200)
	f.cookie = f.call("POST", "login", object{"name": "viewer", "password": "test member password"}, 200).Result().Cookies()[0].Value
	for _, p := range []string{photo + "/thumbnail", photo + "/thumbnail?small=1", photo + "/metadata", folder + "/thumbnail", folder + "/metadata", wav + "/waveform", wav + "/stream"} {
		f.call("GET", p, nil, 403)
	}
}

func TestCameraIcons(t *testing.T) {
	f := setup(t)
	// White embedded image in a black original. The EXIF orientation is 6.
	white := image.NewGray(image.Rect(0, 0, 160, 120))
	for i := range white.Pix {
		white.Pix[i] = 255
	}
	icon := mediaJPEG(white)
	tiff := cameraSample(true)[:512]
	binary.LittleEndian.PutUint32(tiff[194:], uint32(len(icon)))
	header := []byte("\xff\xd8\xff\xe1\x00\x00Exif\x00\x00")
	binary.BigEndian.PutUint16(header[4:], uint16(8+len(tiff)+len(icon)))
	src := bytes.Join([][]byte{header, tiff, icon, cameraSample(false)[524:]}, nil)
	checkImage := func(path string, w, h int, light bool) {
		t.Helper()
		r := f.call("GET", path, nil, 200)
		if bytes.Contains(r.Body.Bytes(), []byte("Exif")) {
			t.Fatal("thumbnail retained EXIF")
		}
		img, err := jpeg.Decode(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		red, _, _, _ := img.At(0, 0).RGBA()
		if img.Bounds() != image.Rect(0, 0, w, h) || (red > 32768) != light {
			t.Fatalf("%s: got %v, red %d", path, img.Bounds(), red)
		}
	}
	file := mediaFile(f, "camera.jpg", src)
	checkImage(file+"/thumbnail?small=1", 96, 128, true)
	checkImage(file+"/thumbnail", 240, 320, false)
	checkImage(file+"/thumbnail?small=1&large=1", 480, 640, false)
	checkImage(file+"/thumbnail?small=1", 96, 128, true)
	for _, field := range []int{58, 182, 194} {
		bad := bytes.Clone(src)
		binary.LittleEndian.PutUint32(photoProfile(bad)[field:], 0xffffffff)
		check(os.WriteFile(f.file("camera.jpg"), bad, 0600))
		checkImage(file+"/thumbnail?small=1", 96, 128, false)
	}
	// A truncated thumbnail with a valid JPEG header must also fall back.
	binary.LittleEndian.PutUint32(photoProfile(src)[194:], uint32(len(icon)/2))
	check(os.WriteFile(f.file("camera.jpg"), src, 0600))
	checkImage(file+"/thumbnail?small=1", 96, 128, false)
}

func TestMediaToolDiscovery(t *testing.T) {
	// Isolate discovery from installed tools. ExifTool needs no startup probe.
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("LUNARIS_MEDIA_TOOLS", "")
	check(os.Unsetenv("LUNARIS_MEDIA_TOOLS"))
	f := setup(t)
	if m := &f.s.media; m.exiftool != "" || m.ffmpeg != "" || m.ffprobe != "" || m.conversion {
		t.Fatal("media tools available on an empty PATH")
	}
	tool := filepath.Join(dir, "exiftool")
	check(os.WriteFile(tool, []byte("#!/bin/sh\nexit 0\n"), 0700))
	f.restart()
	if m := &f.s.media; m.exiftool != tool || m.ffmpeg != "" || m.ffprobe != "" || m.conversion {
		t.Fatal("unset LUNARIS_MEDIA_TOOLS should discover only the installed tool")
	}
	for value, want := range map[string]string{"": "", "0": "", "false": "", "1": tool, "true": tool} {
		t.Setenv("LUNARIS_MEDIA_TOOLS", value)
		f.restart()
		if got := f.s.media.exiftool; got != want {
			t.Errorf("LUNARIS_MEDIA_TOOLS=%q: got %q, want %q", value, got, want)
		}
	}
}

func TestMediaOptionalTools(t *testing.T) {
	t.Setenv("LUNARIS_MEDIA_TOOLS", "1")
	f := setup(t)
	m := &f.s.media
	if m.exiftool != "" {
		raw := mediaFile(f, "camera.nef", cameraSample(true))
		r := f.call("GET", raw+"/thumbnail", nil, 200)
		cfg, e := jpeg.DecodeConfig(r.Body)
		if e != nil || cfg.Width != 240 || cfg.Height != 320 {
			t.Errorf("bad RAW preview %v %v", cfg, e)
		}
	}
	if !m.conversion || m.ffprobe == "" {
		t.Skip("optional media tools unavailable")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, m.ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=size=320x240:rate=8", "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000", "-t", "0.5", "-metadata", "title=Sample", "-c:v", "libx264", "-c:a", "aac", f.file("clip.mp4"))
	if b, e := cmd.CombinedOutput(); e != nil {
		t.Fatalf("%v %s", e, b)
	}
	clip := mediaFile(f, "clip.mp4", nil)
	r := f.call("GET", clip+"/thumbnail", nil, 200)
	cfg, e := jpeg.DecodeConfig(r.Body)
	if e != nil || cfg.Width != 320 || cfg.Height != 240 {
		t.Fatal(cfg, e)
	}
	var meta mediaMetadata
	check(json.Unmarshal(f.call("GET", clip+"/metadata", nil, 200).Body.Bytes(), &meta))
	if meta.Title != "Sample" || meta.Duration <= 0 || meta.Codec != "h264" {
		t.Fatal(meta)
	}
	f.call("GET", clip+"/waveform", nil, 200)
	if out := f.call("GET", clip+"/stream", nil, 200); !bytes.Contains(out.Body.Bytes(), []byte("ftyp")) || out.Header().Get("Content-Type") != "video/mp4" {
		t.Fatal("bad video stream")
	}
	if out := f.call("GET", clip+"/stream?audio=1", nil, 200); out.Body.Len() < 200 || out.Header().Get("Content-Type") != "audio/mpeg" {
		t.Fatal("bad audio stream")
	}
	wav := mediaFile(f, "resume.wav", sampleWAV())
	full := f.call("GET", wav+"/stream", nil, 200).Body.Len()
	resumed := f.call("GET", wav+"/stream?startMs=500", nil, 200)
	if n := resumed.Body.Len(); n < full/3 || n > full*2/3 || resumed.Header().Get("Accept-Ranges") != "none" {
		t.Fatalf("expected about half a second of audio, got %d of %d bytes", n, full)
	}
	for _, start := range []string{"", "-1", "1.2", "4294967296"} {
		f.call("GET", wav+"/stream?startMs="+start, nil, 400)
	}
	f.call("GET", clip+"/stream?startMs=50", nil, 400)
	bad := mediaFile(f, "bad.mp4", []byte("ffconcat version 1.0\nfile clip.mp4\n"))
	f.call("GET", bad+"/thumbnail", nil, 415)
	f.call("GET", bad+"/stream", nil, 415)
	src, e := os.Open(f.file("clip.mp4"))
	check(e)
	defer src.Close()
	_, e = src.Seek(27, io.SeekStart)
	check(e)
	if b := mediaOutput(ctx, src, m.ffmpeg, time.Second, 5, "-version"); b != nil {
		t.Fatal("unbounded output")
	}
	if offset, _ := src.Seek(0, io.SeekCurrent); offset != 27 {
		t.Fatal("changed original offset")
	}
}

func TestMediaPlaylist(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Lists"), 0700))
	first := mediaFile(f, "Lists/#1.wav", sampleWAV())
	second := mediaFile(f, "one two.wav", sampleWAV())
	check(os.Symlink("../one two.wav", f.file("Lists/link.wav")))
	list := mediaFile(f, "Lists/Set.m3u8", []byte("\uFEFF#EXTM3U\r\n#EXTINF:-1,First\n./#1.wav\r\n../one two.wav\nlink.wav\n../../escape.mp3\nhttps://example.org/private.wav\n/private.wav\n./#1.wav"))
	var data struct {
		Tracks  []item
		Skipped int
	}
	check(json.Unmarshal(f.call("GET", list+"/playlist", nil, 200).Body.Bytes(), &data))
	if len(data.Tracks) != 3 || data.Skipped != 4 || "files/"+data.Tracks[0].ID != first || "files/"+data.Tracks[1].ID != second || data.Tracks[2].ID != data.Tracks[0].ID {
		t.Fatal(data)
	}
	f.call("GET", first+"/playlist", nil, 415)
	stream := mediaFile(f, "live.m3u8", []byte("#EXT-X-VERSION:2\none two.wav"))
	f.call("GET", stream+"/playlist", nil, 415)
	uid := f.post("admin/user", object{"name": "viewer", "password": "test member password"})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List | Read}, 200)
	f.call("PUT", "rules?volume="+f.vid, driveRules{Folders: []folderRule{{Principal: uid, Path: "one two.wav", Rights: List}}}, 200)
	f.cookie = f.call("POST", "login", object{"name": "viewer", "password": "test member password"}, 200).Result().Cookies()[0].Value
	check(json.Unmarshal(f.call("GET", list+"/playlist", nil, 200).Body.Bytes(), &data))
	if len(data.Tracks) != 2 || data.Skipped != 5 {
		t.Fatal("restricted track visible", data)
	}
	f.call("GET", second+"/metadata", nil, 403)
}

type previewWriter struct {
	*httptest.ResponseRecorder
	s *Server
	t *testing.T
}

func (w previewWriter) Write(b []byte) (int, error) {
	if len(w.s.media.previews) != 0 {
		w.t.Error("response delivery held a decoder slot")
	}
	return w.ResponseRecorder.Write(b)
}

func TestPreviewSlotLifetime(t *testing.T) {
	f := setup(t)
	path := mediaFile(f, "preview.jpg", cameraSample(false))
	for range 2 {
		w := previewWriter{httptest.NewRecorder(), f.s, t}
		f.s.ServeHTTP(w, f.request("GET", path+"/thumbnail", nil))
		if w.Code != 200 || w.Body.Len() == 0 {
			t.Fatal("missing preview")
		}
	}
}

func TestNativeFLAC(t *testing.T) {
	t.Setenv("LUNARIS_MEDIA_TOOLS", "0")
	f := setup(t)
	data := []byte("fLaC")
	block := func(kind byte, body []byte) {
		data = binary.BigEndian.AppendUint32(data, uint32(kind)<<24|uint32(len(body)))
		data = append(data, body...)
	}
	info := make([]byte, 34)
	binary.BigEndian.PutUint64(info[10:], 44100<<44|88200)
	block(0, info)
	comments := binary.LittleEndian.AppendUint32(make([]byte, 4), 4)
	for _, value := range []string{"title=Rain", "ARTIST=The Studio", "Album=Outside", "COMMENT=private"} {
		comments = binary.LittleEndian.AppendUint32(comments, uint32(len(value)))
		comments = append(comments, value...)
	}
	block(4, comments)
	picture := func(kind uint32, mime string, image []byte) []byte {
		b := binary.BigEndian.AppendUint32(nil, kind)
		b = binary.BigEndian.AppendUint32(b, uint32(len(mime)))
		b = append(b, mime...)
		b = append(b, make([]byte, 20)...)
		b = binary.BigEndian.AppendUint32(b, uint32(len(image)))
		return append(b, image...)
	}
	block(6, picture(4, "image/jpeg", mediaJPEG(image.NewGray(image.Rect(0, 0, 80, 80)))))
	block(0x86, picture(3, "image/jpeg", cameraSample(false)))
	song := mediaFile(f, "Track.FLAC", data)
	metadata := f.call("GET", song+"/metadata", nil, 200).Body
	var meta mediaMetadata
	check(json.Unmarshal(metadata.Bytes(), &meta))
	if meta.Codec != "flac" || meta.Duration != 2 || meta.Title != "Rain" || meta.Album != "Outside" || meta.Artist != "The Studio" || meta.Cover == nil || !*meta.Cover || bytes.Contains(metadata.Bytes(), []byte("private")) {
		t.Fatal(metadata.String())
	}
	for range 2 {
		cover := f.call("GET", song+"/thumbnail", nil, 200).Body
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(cover.Bytes()))
		if err != nil || cfg.Width != 320 || cfg.Height != 240 || bytes.Contains(cover.Bytes(), []byte("Exif")) {
			t.Fatal("bad cover", cfg, err)
		}
		f.restart()
	}
	truncated := picture(3, "image/jpeg", []byte("data"))
	for _, bad := range [][]byte{
		nil, {0, 0, 0, 3, 255, 255, 255, 255}, truncated[:len(truncated)-1],
		picture(3, "-->", []byte("https://example.invalid/cover.jpg")),
		picture(1, "image/png", []byte("icon")),
	} {
		if pic := readPicture(io.NewSectionReader(bytes.NewReader(bad), 0, int64(len(bad))), 0); pic.size != 0 {
			t.Fatal("accepted invalid or non-cover picture", pic)
		}
	}
	// Do not reuse the artwork after the file changes.
	check(os.WriteFile(f.file("Track.FLAC"), data[:42], 0600))
	f.call("GET", song+"/thumbnail?optional=1", nil, 204)
}
