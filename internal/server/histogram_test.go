package server

import (
	"encoding/json"
	"image"
	imgcolor "image/color"
	"image/png"
	"os"
	"testing"
)

func TestPixelReader(t *testing.T) {
	rect := image.Rect(3, 7, 6, 9)
	src := image.NewNRGBA(rect)
	src.SetNRGBA(3, 7, imgcolor.NRGBA{R: 255, G: 47, B: 129, A: 77})
	src.SetNRGBA(4, 8, imgcolor.NRGBA{R: 15, G: 203, B: 3, A: 255})
	// Wrapping the image hides RGBA64At and exercises the fallback.
	for _, img := range []image.Image{src, struct{ image.Image }{src}, image.NewYCbCr(rect, image.YCbCrSubsampleRatio420)} {
		at := pixelReader(img)
		for y := rect.Min.Y; y < rect.Max.Y; y++ {
			for x := rect.Min.X; x < rect.Max.X; x++ {
				r, g, b, a := at(x, y)
				cr, cg, cb, ca := img.At(x, y).RGBA()
				if r != cr || g != cg || b != cb || a != ca {
					t.Fatalf("%T pixel changed at (%d,%d)", img, x, y)
				}
			}
		}
	}
}

func BenchmarkPhotoRaster(b *testing.B) {
	src := image.NewYCbCr(image.Rect(0, 0, 1920, 1080), image.YCbCrSubsampleRatio420)
	b.ReportAllocs()
	for b.Loop() {
		photoRaster(b.Context(), src, 6, 1280)
	}
}

func TestHistogram(t *testing.T) {
	f := setup(t)
	img := image.NewNRGBA(image.Rect(0, 0, 4, 1))
	img.SetNRGBA(0, 0, imgcolor.NRGBA{255, 0, 0, 128})
	img.SetNRGBA(1, 0, imgcolor.NRGBA{255, 255, 255, 255})
	img.SetNRGBA(2, 0, imgcolor.NRGBA{0, 0, 0, 255})
	file, e := os.Create(f.file("photo.png"))
	check(e)
	check(png.Encode(file, img))
	check(file.Close())
	run(f.s.db, "INSERT INTO files VALUES('photo',?,'photo.png')", f.vid)
	get := func() histogram {
		var h histogram
		check(json.Unmarshal(f.call("GET", "files/photo/histogram", nil, 200).Body.Bytes(), &h))
		return h
	}
	h := get()
	if h.Pixels != 3 || h.Preview || h.Red[255] != 2 || h.Green[0] != 2 || h.Blue[255] != 1 || h.Luma[54] != 1 || h.Luma[255] != 1 || h.Luma[0] != 1 {
		t.Fatal("incorrect RGB, luma or alpha")
	}
	uid := f.post("admin/user", object{"name": "reader", "password": "reader password"})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": List}, 200)
	f.cookie = f.call("POST", "login", object{"name": "reader", "password": "reader password"}, 200).Result().Cookies()[0].Value
	f.call("GET", "files/photo/histogram", nil, 403)
}
