//go:build ignore

// genimages renders the bundled starter images (procedural, deterministic, no third-party content; ADR-0846).
//
//	go run packages/templates/scripts/genimages.go
//
// writes packages/templates/starter-assets/<starter>/<path> (project-relative paths of the starter).
// packages/cli/template-assets and server/internal/sites/starter_assets are byte copies (checked by tests).
// Only the Go standard library is used.
package main

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"runtime"
)

type rgb struct{ r, g, b float64 }

func hex(v uint32) rgb { return rgb{float64(v >> 16 & 255), float64(v >> 8 & 255), float64(v & 255)} }

func mix(a, b rgb, t float64) rgb {
	t = math.Max(0, math.Min(1, t))
	return rgb{a.r + (b.r-a.r)*t, a.g + (b.g-a.g)*t, a.b + (b.b-a.b)*t}
}

type canvas struct {
	w, h int
	px   []rgb
}

func newCanvas(w, h int, top, bottom rgb) *canvas {
	c := &canvas{w: w, h: h, px: make([]rgb, w*h)}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			t := float64(y)/float64(h)*0.8 + float64(x)/float64(w)*0.2
			c.px[y*w+x] = mix(top, bottom, t)
		}
	}
	return c
}

// disc blends a soft-edged disc (feather in px) with opacity a.
func (c *canvas) disc(cx, cy, r, feather float64, col rgb, a float64) {
	x0, x1 := int(math.Max(0, cx-r-feather)), int(math.Min(float64(c.w-1), cx+r+feather))
	y0, y1 := int(math.Max(0, cy-r-feather)), int(math.Min(float64(c.h-1), cy+r+feather))
	for y := y0; y <= y1; y++ {
		for x := x0; x <= x1; x++ {
			d := math.Hypot(float64(x)-cx, float64(y)-cy)
			k := 1 - math.Max(0, math.Min(1, (d-r)/math.Max(1, feather)+0.5))
			if k > 0 {
				i := y*c.w + x
				c.px[i] = mix(c.px[i], col, k*a)
			}
		}
	}
}

// rect blends an axis-aligned rectangle with rounded corners.
func (c *canvas) rect(x0, y0, x1, y1, radius float64, col rgb, a float64) {
	for y := int(math.Max(0, y0)); y < int(math.Min(float64(c.h), y1)); y++ {
		for x := int(math.Max(0, x0)); x < int(math.Min(float64(c.w), x1)); x++ {
			dx := math.Max(0, math.Max(x0+radius-float64(x), float64(x)-(x1-radius)))
			dy := math.Max(0, math.Max(y0+radius-float64(y), float64(y)-(y1-radius)))
			if math.Hypot(dx, dy) <= radius {
				i := y*c.w + x
				c.px[i] = mix(c.px[i], col, a)
			}
		}
	}
}

// bokeh scatters soft light discs.
func (c *canvas) bokeh(seed int64, n int, col rgb) {
	r := rand.New(rand.NewSource(seed))
	for i := 0; i < n; i++ {
		rad := 10 + r.Float64()*float64(c.w)/9
		c.disc(r.Float64()*float64(c.w), r.Float64()*float64(c.h), rad, rad*0.6, col, 0.10+r.Float64()*0.18)
	}
}

// grain adds a little deterministic noise so JPEG gradients do not band.
func (c *canvas) grain(seed int64, amount float64) {
	r := rand.New(rand.NewSource(seed))
	for i := range c.px {
		n := (r.Float64() - 0.5) * amount
		c.px[i] = rgb{c.px[i].r + n, c.px[i].g + n, c.px[i].b + n}
	}
}

func (c *canvas) save(path string) {
	img := image.NewRGBA(image.Rect(0, 0, c.w, c.h))
	clamp := func(v float64) uint8 { return uint8(math.Max(0, math.Min(255, math.Round(v)))) }
	for i, p := range c.px {
		img.SetRGBA(i%c.w, i/c.w, color.RGBA{clamp(p.r), clamp(p.g), clamp(p.b), 255})
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 74}); err != nil {
		panic(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		panic(err)
	}
	if err := os.WriteFile(path, b.Bytes(), 0o644); err != nil {
		panic(err)
	}
}

// portrait: a stylised head-and-shoulders silhouette in front of bokeh.
func portrait(seed int64, bgTop, bgBottom, light, skin, cloth rgb) *canvas {
	c := newCanvas(480, 480, bgTop, bgBottom)
	c.bokeh(seed, 26, light)
	c.disc(240, 520, 190, 6, cloth, 1)                            // shoulders
	c.rect(205, 270, 275, 360, 30, skin, 1)                       // neck
	c.disc(240, 185, 100, 4, mix(cloth, rgb{20, 16, 14}, 0.6), 1) // hair
	c.disc(240, 232, 80, 4, skin, 1)                              // face
	c.disc(205, 115, 140, 90, light, 0.12)                        // rim light
	c.grain(seed+1, 6)
	return c
}

func main() {
	_, self, _, _ := runtime.Caller(0)
	out := filepath.Join(filepath.Dir(self), "..", "starter-assets")

	portrait(11, hex(0xF6C9A8), hex(0xC96F53), hex(0xFFF3E0), hex(0xE9B48F), hex(0x7C3A2D)).
		save(filepath.Join(out, "personal", "me.jpg"))
	portrait(23, hex(0xFFE066), hex(0xFF5A8A), hex(0xFFFFFF), hex(0xF1C27D), hex(0x3A2E8C)).
		save(filepath.Join(out, "linkinbio", "me.jpg"))
	// The personal sample site (samples/personal; server/internal/business/seeddata/personal is its byte copy).
	portrait(37, hex(0xD9F0E3), hex(0x2F7D6D), hex(0xF0FFF8), hex(0xE8B996), hex(0x1E3A34)).
		save(filepath.Join(filepath.Dir(self), "..", "..", "..", "samples", "personal", "jiwoo.jpg"))

	// Gallery shots, matching the starter's works (Moonbean Coffee, Quiet Pages, Han River Run).
	coffee := newCanvas(720, 540, hex(0xF3E3CF), hex(0xC2410C))
	coffee.bokeh(31, 18, hex(0xFFF7ED))
	coffee.rect(250, 170, 470, 420, 34, hex(0xFFFBF5), 1) // cup
	coffee.disc(500, 290, 58, 3, hex(0xFFFBF5), 1)        // handle
	coffee.disc(500, 290, 30, 3, mix(hex(0xF3E3CF), hex(0xC2410C), 0.55), 1)
	coffee.rect(250, 170, 470, 205, 18, hex(0x5B2C12), 1) // coffee surface
	coffee.rect(305, 260, 415, 330, 55, hex(0xC2410C), 1) // logo
	coffee.disc(360, 295, 20, 2, hex(0xFFFBF5), 1)
	coffee.rect(170, 420, 560, 440, 10, hex(0x7C2D12), 0.5) // shadow
	coffee.grain(32, 5)
	coffee.save(filepath.Join(out, "gallery", "shots", "moonbean.jpg"))

	books := newCanvas(720, 540, hex(0x374151), hex(0x111827))
	books.bokeh(41, 10, hex(0x9CA3AF))
	for i, col := range []uint32{0xF9FAFB, 0xD1D5DB, 0xFDE68A, 0xF9FAFB, 0xE5E7EB, 0xFCA5A5} {
		x := 150 + float64(i)*72
		h := 250 + float64((i*37)%60)
		books.rect(x, 440-h, x+60, 440, 6, hex(col), 1)
		books.rect(x+12, 440-h+28, x+48, 440-h+36, 2, hex(0x1F2937), 0.8)
	}
	books.rect(110, 440, 610, 456, 4, hex(0x9CA3AF), 1)
	books.grain(42, 5)
	books.save(filepath.Join(out, "gallery", "shots", "quiet-pages.jpg"))

	river := newCanvas(720, 540, hex(0xBAE6FD), hex(0x0E7490))
	river.disc(560, 120, 60, 30, hex(0xFFF7D6), 0.9) // sun
	for k := 0; k < 7; k++ {
		y0 := 300 + float64(k)*34
		for x := 0; x < 720; x++ {
			y := y0 + 10*math.Sin(float64(x)/60+float64(k))
			river.rect(float64(x), y, float64(x+1), y+18, 0, mix(hex(0x67E8F9), hex(0x155E75), float64(k)/7), 0.55)
		}
	}
	river.rect(0, 250, 720, 262, 0, hex(0x334155), 0.6) // bridge deck
	for x := 40.0; x < 720; x += 110 {
		river.rect(x, 262, x+14, 330, 3, hex(0x334155), 0.6)
	}
	river.grain(52, 5)
	river.save(filepath.Join(out, "gallery", "shots", "han-river.jpg"))
}
