package media

import (
	"image"
	"math"
	"strings"

	xdraw "golang.org/x/image/draw"
)

// BlurHash (https://blurha.sh, the algorithm by Wolt, MIT) of an image: the placeholder format named by design.md
// D-13.1 and reserved as assets.placeholder / AssetRef.placeholder / WIR asset.placeholder. 4×3 components for
// landscape images, 3×4 for portrait (26 characters). The image is first reduced to at most 32 px on the long side;
// BlurHash keeps only low frequencies, so this does not change the result meaningfully.

const base83Chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~"

func base83(v, length int, b *strings.Builder) {
	for i := 1; i <= length; i++ {
		d := (v / int(math.Pow(83, float64(length-i)))) % 83
		b.WriteByte(base83Chars[d])
	}
}

func srgbToLinear(v uint8) float64 {
	f := float64(v) / 255
	if f <= 0.04045 {
		return f / 12.92
	}
	return math.Pow((f+0.055)/1.055, 2.4)
}

func linearToSRGB(v float64) int {
	v = math.Max(0, math.Min(1, v))
	if v <= 0.0031308 {
		return int(v*12.92*255 + 0.5)
	}
	return int((1.055*math.Pow(v, 1/2.4)-0.055)*255 + 0.5)
}

func signPow(v, e float64) float64 { return math.Copysign(math.Pow(math.Abs(v), e), v) }

// blurhashOf returns the BlurHash of img ("" for an empty image).
func blurhashOf(img image.Image) string {
	b := img.Bounds()
	if b.Dx() <= 0 || b.Dy() <= 0 {
		return ""
	}
	nx, ny := 4, 3
	if b.Dy() > b.Dx() {
		nx, ny = 3, 4
	}
	tw, th := b.Dx(), b.Dy()
	if tw > 32 || th > 32 {
		if tw >= th {
			tw, th = 32, maxInt(1, th*32/tw)
		} else {
			tw, th = maxInt(1, tw*32/th), 32
		}
	}
	small := image.NewNRGBA(image.Rect(0, 0, tw, th))
	xdraw.BiLinear.Scale(small, small.Bounds(), img, b, xdraw.Src, nil)
	// Linear RGB, premultiplied by alpha so transparent pixels do not contribute their (undefined) colour.
	lin := make([][3]float64, tw*th)
	for y := 0; y < th; y++ {
		for x := 0; x < tw; x++ {
			i := small.PixOffset(x, y)
			a := float64(small.Pix[i+3]) / 255
			lin[y*tw+x] = [3]float64{srgbToLinear(small.Pix[i]) * a, srgbToLinear(small.Pix[i+1]) * a, srgbToLinear(small.Pix[i+2]) * a}
		}
	}
	factors := make([][3]float64, 0, nx*ny)
	for j := 0; j < ny; j++ {
		for i := 0; i < nx; i++ {
			norm := 2.0
			if i == 0 && j == 0 {
				norm = 1
			}
			var f [3]float64
			for y := 0; y < th; y++ {
				by := math.Cos(math.Pi * float64(j) * float64(y) / float64(th))
				for x := 0; x < tw; x++ {
					basis := norm * math.Cos(math.Pi*float64(i)*float64(x)/float64(tw)) * by
					p := lin[y*tw+x]
					f[0] += basis * p[0]
					f[1] += basis * p[1]
					f[2] += basis * p[2]
				}
			}
			scale := 1 / float64(tw*th)
			factors = append(factors, [3]float64{f[0] * scale, f[1] * scale, f[2] * scale})
		}
	}
	var sb strings.Builder
	base83((nx-1)+(ny-1)*9, 1, &sb)
	maxVal := 1.0
	if len(factors) > 1 {
		actual := 0.0
		for _, f := range factors[1:] {
			for _, c := range f {
				actual = math.Max(actual, math.Abs(c))
			}
		}
		q := int(math.Max(0, math.Min(82, math.Floor(actual*166-0.5))))
		maxVal = float64(q+1) / 166
		base83(q, 1, &sb)
	} else {
		base83(0, 1, &sb)
	}
	dc := factors[0]
	base83(linearToSRGB(dc[0])<<16|linearToSRGB(dc[1])<<8|linearToSRGB(dc[2]), 4, &sb)
	for _, f := range factors[1:] {
		q := func(v float64) int {
			return int(math.Max(0, math.Min(18, math.Floor(signPow(v/maxVal, 0.5)*9+9.5))))
		}
		base83(q(f[0])*19*19+q(f[1])*19+q(f[2]), 2, &sb)
	}
	return sb.String()
}
