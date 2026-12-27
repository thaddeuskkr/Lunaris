package server

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/image/font"
	"golang.org/x/image/font/opentype"
)

// A test server re-executes the test binary instead of main.go.
func TestMain(m *testing.M) {
	if len(os.Args) >= 2 && os.Args[1] == "raw-preview" {
		if RenderRaw(os.Args[2:]...) != nil {
			os.Exit(1)
		}
		return
	}
	os.Exit(m.Run())
}

func TestNativeRawPreview(t *testing.T) {
	t.Setenv("LUNARIS_MEDIA_TOOLS", "")
	f := setup(t)
	// IFD1 points outside both the EXIF prefix and the vendor scan window.
	raw := cameraSample(true)
	header := raw[:512]
	binary.LittleEndian.PutUint32(header[182:], 10<<20)
	file, err := os.Create(f.file("camera.NEF"))
	check(err)
	_, err = file.Write(header)
	check(err)
	_, err = file.WriteAt(raw[512:], 10<<20)
	check(err)
	check(file.Close())
	photo := mediaFile(f, "camera.NEF", nil)
	for q, side := range map[string]int{"": 320, "?small=1": 128, "?large=1": 640} {
		w := f.call("GET", photo+"/thumbnail"+q, nil, 200)
		cfg, err := jpeg.DecodeConfig(w.Body)
		if err != nil || cfg.Width != side*3/4 || cfg.Height != side {
			t.Fatal(q, err, cfg)
		}
	}
	if !strings.Contains(f.call("GET", photo+"/histogram", nil, 200).Body.String(), `"Preview":true`) {
		t.Fatal("expected preview histogram")
	}
	// Vendor-specific containers may have more than one embedded JPEG.
	buf := append([]byte("ftypcrx "), mediaJPEG(image.NewGray(image.Rect(0, 0, 72, 56)))...)
	buf = append(buf, raw[512:]...)
	camera := mediaFile(f, "camera.cr3", buf)
	cfg, err := jpeg.DecodeConfig(f.call("GET", camera+"/thumbnail?large=1", nil, 200).Body)
	if err != nil || cfg.Width != 640 {
		t.Fatal(cfg, err)
	}
}

func TestProtectedGuestImage(t *testing.T) {
	t.Setenv("LUNARIS_MEDIA_TOOLS", "")
	f := setup(t)
	check(os.Mkdir(f.file("Album"), 0700))
	id := func(name string, data []byte) string { return strings.TrimPrefix(mediaFile(f, name, data), "files/") }
	dir := id("Album", nil)
	img := cameraSample(false)
	jpg := id("Album/photo.jpg", img)
	raw := id("Album/photo.nef", cameraSample(true))
	big := id("large.jpg", mediaJPEG(image.NewGray(image.Rect(0, 0, 2800, 1400))))
	broken := id("bad.jpg", []byte("never serve this"))
	link := func(in object) string {
		in["permissions"] = guestRead
		var l struct{ URL string }
		check(json.Unmarshal(f.call("POST", "shares", in, 200).Body.Bytes(), &l))
		return "public/" + strings.TrimPrefix(l.URL, f.s.Config.URL+"/s/")
	}
	folder := link(object{"id": dir})
	selection := link(object{"ids": []string{jpg, raw}})
	paths := []string{link(object{"id": jpg}) + "/preview", folder + "/preview?path=photo.jpg", selection + "/preview?path=photo.jpg", selection + "/preview?path=photo.nef", link(object{"id": raw}) + "/preview", link(object{"id": big}) + "/preview"}
	bad := link(object{"id": broken})
	f.cookie = ""
	for _, path := range paths {
		w := f.call("GET", path, nil, 200)
		data := w.Body.Bytes()
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil || max(cfg.Width, cfg.Height) > 1920 || bytes.Contains(data, []byte("Exif")) || bytes.Contains(data, []byte("Canon")) || bytes.Equal(img, data) || w.Header().Get("Content-Type") != "image/jpeg" {
			t.Fatal("unprotected preview", cfg, err)
		}
		req := f.request("GET", path, nil)
		req.Header.Set("Range", "bytes=2-30")
		partial := httptest.NewRecorder()
		f.s.ServeHTTP(partial, req)
		if partial.Code != 206 || !bytes.Equal(partial.Body.Bytes(), data[2:31]) {
			t.Fatal("range mismatch")
		}
		f.call("GET", strings.Replace(path, "/preview", "/download", 1), nil, 403)
	}
	f.call("GET", bad+"/preview", nil, 415)
}

func TestWatermarkLineWidth(t *testing.T) {
	face, err := opentype.NewFace(markFont, &opentype.FaceOptions{Size: 17, DPI: 72})
	check(err)
	defer face.Close()
	d := font.Drawer{Face: face}
	for _, line := range []string{"", "A", "AV", "ÁV", "旅行 📷", "Lens 16–35mm ƒ/2.8"} {
		for limit := -1; limit <= d.MeasureString(line).Ceil()+1; limit++ {
			// Compare against measuring every shortened line, including
			// the single-rune fallback when even an ellipsis won't fit.
			want := []rune(line)
			for len(want) > 1 && d.MeasureString(string(want)).Ceil() > limit {
				want = append(want[:len(want)-2], '…')
			}
			got, width := fitWatermarkLine(&d, line, limit)
			if got != string(want) || width != d.MeasureString(got).Ceil() {
				t.Fatalf("%q at %dpx: got %q (%dpx), want %q", line, limit, got, width, string(want))
			}
		}
	}
}

func TestPhotoWatermarks(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Gallery"), 0700))
	folder := strings.TrimPrefix(mediaFile(f, "Gallery", nil), "files/")
	file := strings.TrimPrefix(mediaFile(f, "Gallery/portrait.jpg", cameraSample(false)), "files/")
	account := defaultWatermark()
	account.Credit = "Photographer"
	account.Camera = true
	account.Date = true
	f.call("PUT", "preferences/watermark", account, 200)
	f.call("PUT", "preferences/watermark", object{"credit": "bad", "position": "unknown", "opacity": 90}, 400)
	var meta mediaMetadata
	parsePhoto(cameraSample(false), &meta)
	if lines := strings.Join(account.lines(meta), " "); lines != "Photographer Canon EOS R6 2026-06-15" {
		t.Fatal(lines)
	}
	type link struct{ ID, URL string }
	publish := func(obj object) link {
		obj["permissions"] = guestRead
		var l link
		check(json.Unmarshal(f.call("POST", "shares", obj, 200).Body.Bytes(), &l))
		l.URL = "public/" + strings.TrimPrefix(l.URL, f.s.Config.URL+"/s/") + "/preview"
		return l
	}
	first := publish(object{"id": file})
	mark := defaultWatermark()
	mark.Position = "center"
	mark.Credit = "Client proof"
	gallery := publish(object{"id": folder, "watermark": mark, "folderWatermark": "save"})
	other := publish(object{"id": folder})
	preview := func(l link) []byte {
		if l.ID != first.ID {
			l.URL += "?path=portrait.jpg"
		}
		return f.call("GET", l.URL, nil, 200).Body.Bytes()
	}
	a, b := preview(first), preview(gallery)
	if bytes.Equal(a, b) || !bytes.Equal(preview(other), b) {
		t.Fatal("account or folder override was ignored")
	}
	f.call("PUT", "preferences/watermark", defaultWatermark(), 200)
	f.restart()
	if !bytes.Equal(preview(first), a) {
		t.Fatal("existing links must keep their original watermark")
	}
	f.call("PUT", "shares/"+other.ID, object{"permissions": guestRead, "watermark": account, "folderWatermark": "reset"}, 200)
	if !bytes.Equal(preview(other), a) || !bytes.Equal(preview(gallery), b) {
		t.Fatal("preview cache leaked across links")
	}
	if strings.Contains(f.call("GET", "preferences/watermark?folder="+folder, nil, 200).Body.String(), "Client proof") {
		t.Fatal("folder preference not reset")
	}
	f.call("PUT", "shares/"+other.ID, object{"permissions": guestRead | guestGet}, 200)
	if !bytes.Equal(preview(other), cameraSample(false)) {
		t.Fatal("download-enabled preview changed")
	}
}

// A single uncompressed 16-bit Bayer strip, with no JPEG or thumbnail IFD.
func sensorDNG(w, h, orientation int) []byte {
	le := binary.LittleEndian
	const start = 1024
	data := make([]byte, start+2*w*h)
	copy(data, "II*\x00\x08")
	tags := [][4]int{
		{256, 4, 1, w}, {257, 4, 1, h}, {258, 3, 1, 16}, {259, 3, 1, 1}, {262, 3, 1, 32803},
		{271, 2, 8, 400}, {272, 2, 8, 416}, {273, 4, 1, start}, {274, 3, 1, orientation},
		{277, 3, 1, 1}, {278, 4, 1, h}, {279, 4, 1, w * h * 2}, {284, 3, 1, 1},
		{33421, 3, 2, 0x20002}, {33422, 1, 4, 0x02010100}, {50706, 1, 4, 0x401}, {50707, 1, 4, 0x101},
		{50708, 2, 8, 416}, {50717, 4, 1, 65535}, {50721, 10, 9, 500}, {50728, 5, 3, 600}, {50778, 3, 1, 21},
	}
	le.PutUint16(data[8:], uint16(len(tags)))
	for i, t := range tags {
		e := data[10+i*12:]
		le.PutUint16(e, uint16(t[0]))
		le.PutUint16(e[2:], uint16(t[1]))
		le.PutUint32(e[4:], uint32(t[2]))
		le.PutUint32(e[8:], uint32(t[3]))
	}
	copy(data[400:], "Lunaris")
	copy(data[416:], "TestCam")
	for i := range 9 {
		if i%4 == 0 {
			data[500+i*8] = 1
		}
		data[504+i*8] = 1
	}
	for i := range 3 {
		data[600+i*8] = 1
		data[604+i*8] = 1
	}
	for y := range h {
		for x := range w {
			intensity := 1024 + (x*30000/w + y*25000/h)
			le.PutUint16(data[start+2*(y*w+x):], uint16(intensity))
		}
	}
	return data
}

func TestDevelopedRawCache(t *testing.T) {
	t.Setenv("LUNARIS_MEDIA_TOOLS", "")
	f := setup(t)
	const name = "Sensor.DNG"
	original := sensorDNG(960, 640, 6)
	if bytes.Contains(original, []byte{0xff, 0xd8, 0xff}) {
		t.Fatal("fixture contains JPEG marker")
	}
	photo := mediaFile(f, name, original)
	st, err := os.Stat(f.file(name))
	check(err)
	key := func(side int) string { return thumbnailKey(f.vid, name, mediaIdentity(st), side) }
	f.s.refreshIndex(f.vid)
	grid, icon, large := key(gridSide), key(iconSide), key(viewerSide)
	wait := func() {
		t.Helper()
		for deadline := time.Now().Add(15 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			if f.s.media.disk.has(grid, icon, large) {
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("missing background images: %s", f.call("GET", "admin/thumbnail-cache", nil, 200).Body.String())
			}
		}
	}
	wait()
	if f.s.media.cached(large) != nil {
		t.Fatal("background work should stay on disk")
	}
	clean := f.s.media.disk.read(large)
	checkImage := func(data []byte, w, h int) {
		t.Helper()
		img, err := jpeg.Decode(bytes.NewReader(data))
		if err != nil || img.Bounds().Dx() != w || img.Bounds().Dy() != h || bytes.Contains(data, []byte("Lunaris")) || bytes.Contains(data, []byte("Exif")) {
			t.Fatalf("bad sensor preview: %v (%d bytes), expected %d x %d", err, len(data), w, h)
		}
		a, _, _, _ := img.At(w-5, 5).RGBA()
		b, _, _, _ := img.At(5, h-5).RGBA()
		if b <= a+5000 {
			t.Fatal("sensor gradient missing or orientation incorrect", a, b)
		}
	}
	checkImage(clean, 320, 480)
	f.restart()
	m := &f.s.media
	var counts struct{ Entries, RawPreviews int }
	check(json.Unmarshal(f.call("GET", "admin/thumbnail-cache", nil, 200).Body.Bytes(), &counts))
	if counts.Entries != 3 || counts.RawPreviews != 1 {
		t.Fatal("bad RAW cache accounting after restart", counts)
	}
	// Occupy the only RAW slot. A disk hit must never launch the decoder.
	_, release := m.raw.acquire(t.Context(), large, false)
	func() {
		defer release()
		for _, s := range []struct {
			query, key string
			w, h       int
		}{{"?large=1", large, 320, 480}, {"?small=1", icon, 85, 128}, {"", grid, 213, 320}} {
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			w := httptest.NewRecorder()
			f.s.ServeHTTP(w, f.request("GET", photo+"/thumbnail"+s.query, nil).WithContext(ctx))
			cancel()
			if !bytes.Equal(w.Body.Bytes(), m.disk.read(s.key)) {
				t.Fatal("miss after restart", s.query)
			}
			checkImage(w.Body.Bytes(), s.w, s.h)
		}
	}()
	if !strings.Contains(f.call("GET", photo+"/histogram", nil, 200).Body.String(), `"Preview":true`) {
		t.Fatal("expected rendered histogram")
	}
	var link struct{ URL string }
	check(json.Unmarshal(f.call("POST", "shares", object{"id": strings.TrimPrefix(photo, "files/"), "permissions": guestRead}, 200).Body.Bytes(), &link))
	cookie := f.cookie
	f.cookie = ""
	guest := f.call("GET", "public/"+strings.TrimPrefix(link.URL, f.s.Config.URL+"/s/")+"/preview", nil, 200).Body.Bytes()
	f.cookie = cookie
	checkImage(guest, 320, 480)
	if bytes.Equal(guest, clean) || !bytes.Equal(m.disk.read(large), clean) {
		t.Fatal("guest and clean views mixed")
	}
	if src, err := os.ReadFile(f.file(name)); err != nil || !bytes.Equal(src, original) {
		t.Fatal("original changed")
	}
	// Repair even if both smaller images still exist and memory is populated.
	check(os.WriteFile(filepath.Join(m.disk.root.Name(), large+".thumb"), []byte("corrupt"), 0600))
	f.call("POST", "admin/thumbnail-cache", object{"volume": f.vid}, 200)
	for deadline := time.Now().Add(15 * time.Second); !bytes.Equal(m.disk.read(large), clean); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("repair did not regenerate the viewer preview")
		}
	}
	f.call("DELETE", "admin/thumbnail-cache", nil, 200)
	if m.cached(large) != nil || m.disk.has(large) {
		t.Fatal("viewer persisted after clear")
	}
	m.disk.resize(0)
	checkImage(f.call("GET", photo+"/thumbnail?large=1", nil, 200).Body.Bytes(), 320, 480)
	if m.disk.has(large) {
		t.Fatal("disk limit zero did not disable writes")
	}
	// Same file name with a changed orientation must bypass the old key.
	check(os.WriteFile(f.file(name), sensorDNG(960, 640, 1), 0600))
	img, err := jpeg.DecodeConfig(f.call("GET", photo+"/thumbnail?large=1", nil, 200).Body)
	if err != nil || img.Width != 480 || img.Height != 320 {
		t.Fatal("stale preview after edit", img, err)
	}
	check(os.WriteFile(f.file(name), []byte("not a RAW"), 0600))
	f.call("GET", photo+"/thumbnail?optional=1", nil, 204)
	f.call("GET", photo+"/thumbnail?large=1", nil, 415)
}

// Clearing during sensor development must stop the child and prevent all
// three variants from reappearing when the worker returns.
func TestClearDuringRawDevelopment(t *testing.T) {
	root, err := os.OpenRoot(t.TempDir())
	check(err)
	defer root.Close()
	check(root.WriteFile("sensor.dng", sensorDNG(3000, 2000, 1), 0600))
	disk, err := newThumbnailCache(t.TempDir(), 32<<20)
	check(err)
	defer disk.root.Close()
	m := mediaService{disk: disk}
	m.raw.configure(defaults().RAWPreviews)
	done := make(chan bool, 1)
	generation := disk.generation.Load()
	ctx, finish := disk.beginPass(t.Context(), generation)
	go func() {
		ok := m.warmPhoto(ctx, root, "fixture", "sensor.dng", generation, false)
		finish()
		done <- ok
	}()
	for {
		m.raw.mu.Lock()
		started := len(m.raw.active) > 0
		m.raw.mu.Unlock()
		if started {
			break
		}
		select {
		case <-done:
			t.Fatal("RAW worker exited before cancellation")
		case <-time.After(time.Millisecond):
		}
	}
	if _, err = m.clearThumbnails(); err != nil {
		t.Fatal(err)
	}
	select {
	case ok := <-done:
		if ok || len(disk.files) != 0 || disk.used != 0 || disk.rawPreviews != 0 || disk.stopPass != nil || len(m.raw.active) != 0 {
			t.Fatal("cancelled RAW work left cache entries or a running renderer")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("RAW worker did not stop")
	}
}
