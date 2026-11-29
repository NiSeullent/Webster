package media

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"image/jpeg"
	"image/png"

	xdraw "golang.org/x/image/draw"
	"golang.org/x/image/webp"
)

// Raster processing for uploads and variants (ADR-0843, ADR-0848). Everything is pure Go: the standard library
// codecs, and golang.org/x/image for WebP decoding and resampling. Every decode is preceded by inspectRaster (frames.go:
// the canvas and every frame against the pixel guard, frame sizes against their container) and runs under a decode
// slot, so that concurrent requests cannot multiply the peak memory. Uploads and variant renders have separate slots:
// anonymous variant requests cannot delay uploads.

const (
	// maxSide and maxPixels are the decompression-bomb guard, checked on the header before any pixel is decoded.
	// 50 MP covers 48–50 MP phone cameras; a decoded 50 MP JPEG is ~75 MB (YCbCr 4:2:0).
	maxSide   = 20000
	maxPixels = 50_000_000
	// maxStoredSide: JPEG and PNG originals are re-encoded at most this large on the long side (the largest variant
	// getAssetContent can deliver is 4096 px as well).
	maxStoredSide = 4096
)

var errTooLarge = errors.New("media: image dimensions too large")

// uploadSlots and variantSlots bound concurrent decodes (each may hold ~100–250 MB at the limits).
var (
	uploadSlots  = make(chan struct{}, 2)
	variantSlots = make(chan struct{}, 2)
)

func acquireDecode(ctx context.Context, slots chan struct{}) (func(), error) {
	select {
	case slots <- struct{}{}:
		return func() { <-slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// dimsAllowed is the bomb guard on header dimensions.
func dimsAllowed(w, h int) bool {
	return w > 0 && h > 0 && w <= maxSide && h <= maxSide && int64(w)*int64(h) <= maxPixels
}

// decodable reports whether the server can decode (and therefore resize and placeholder) the type.
func decodable(mime string) bool {
	switch mime {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
		return true
	}
	return false
}

// decodeStill decodes a JPEG, a PNG (the default image), a GIF (the first frame) or a still WebP. The caller has run
// inspectRaster on data.
func decodeStill(mime string, data []byte) (image.Image, error) {
	r := bytes.NewReader(data)
	switch mime {
	case "image/jpeg":
		return jpeg.Decode(r)
	case "image/png":
		return png.Decode(r)
	case "image/gif":
		return gif.Decode(r) // first frame only
	case "image/webp":
		return webp.Decode(r)
	}
	return nil, errors.New("media: not a decodable raster type")
}

// opaque reports whether every pixel is fully opaque.
func opaque(img image.Image) bool {
	if o, ok := img.(interface{ Opaque() bool }); ok {
		return o.Opaque()
	}
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if _, _, _, a := img.At(x, y).RGBA(); a != 0xffff {
				return false
			}
		}
	}
	return true
}

// toNRGBA copies img into a new NRGBA at origin (0,0).
func toNRGBA(img image.Image) *image.NRGBA {
	b := img.Bounds()
	out := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(out, out.Bounds(), img, b.Min, draw.Src)
	return out
}

// orient applies an EXIF orientation (1–8) to img.
func orient(img image.Image, o int) image.Image {
	if o < 2 || o > 8 {
		return img
	}
	src := toNRGBA(img)
	w, h := src.Rect.Dx(), src.Rect.Dy()
	dw, dh := w, h
	if o >= 5 {
		dw, dh = h, w
	}
	dst := image.NewNRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch o {
			case 2:
				dx, dy = w-1-x, y
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dx, dy = x, h-1-y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			si := src.PixOffset(x, y)
			di := dst.PixOffset(dx, dy)
			copy(dst.Pix[di:di+4], src.Pix[si:si+4])
		}
	}
	return dst
}

// scaleTo resamples img to exactly w×h (Catmull-Rom; x/image/draw widens the kernel when downscaling, so this is
// an area-correct reduction rather than point sampling).
func scaleTo(img image.Image, w, h int) image.Image {
	b := img.Bounds()
	if b.Dx() == w && b.Dy() == h {
		return img
	}
	dst := image.NewNRGBA(image.Rect(0, 0, w, h))
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), img, b, xdraw.Src, nil)
	return dst
}

// cropScale crops the centred region of img with aspect w:h and scales it to w×h (fit=cover).
func cropScale(img image.Image, w, h int) image.Image {
	b := img.Bounds()
	iw, ih := b.Dx(), b.Dy()
	// Largest centred crop with ratio w:h.
	cw, ch := iw, iw*h/w
	if ch > ih {
		cw, ch = ih*w/h, ih
	}
	if cw < 1 {
		cw = 1
	}
	if ch < 1 {
		ch = 1
	}
	x0 := b.Min.X + (iw-cw)/2
	y0 := b.Min.Y + (ih-ch)/2
	dst := image.NewNRGBA(image.Rect(0, 0, w, h))
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), img, image.Rect(x0, y0, x0+cw, y0+ch), xdraw.Src, nil)
	return dst
}

// capSide downsizes img so that its long side is at most max.
func capSide(img image.Image, max int) image.Image {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= max && h <= max {
		return img
	}
	if w >= h {
		return scaleTo(img, max, maxInt(1, (h*max+w/2)/w))
	}
	return scaleTo(img, maxInt(1, (w*max+h/2)/h), max)
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// encodeRaster writes img as JPEG (quality 85, opaque images) or PNG.
func encodeRaster(img image.Image, format string) ([]byte, error) {
	var out bytes.Buffer
	switch format {
	case "jpeg":
		// JPEG has no alpha: flatten onto white so transparent pixels do not turn black.
		if !opaque(img) {
			b := img.Bounds()
			flat := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
			draw.Draw(flat, flat.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
			draw.Draw(flat, flat.Bounds(), img, b.Min, draw.Over)
			img = flat
		}
		if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 85}); err != nil {
			return nil, err
		}
	case "png":
		enc := png.Encoder{CompressionLevel: png.DefaultCompression}
		if err := enc.Encode(&out, img); err != nil {
			return nil, err
		}
	default:
		return nil, errors.New("media: unsupported output format " + format)
	}
	return out.Bytes(), nil
}

// processed is the result of preparing an uploaded image for storage.
type processed struct {
	data        []byte
	width       int
	height      int
	placeholder string // BlurHash; empty when the type cannot be decoded (AVIF)
}

// processImage validates, normalises and strips an uploaded image (frame inspection and bomb guard → decode →
// orientation → size cap → re-encode for JPEG and still PNG; container-level metadata stripping for APNG, GIF, WebP
// and AVIF), and computes its BlurHash. Animated images keep their animation and are not resized.
func processImage(ctx context.Context, mime string, data []byte) (processed, error) {
	if mime == "image/avif" {
		w, h, ok := avifSize(data)
		if !ok {
			return processed{}, errUndecodable
		}
		if !dimsAllowed(w, h) {
			return processed{}, errTooLarge
		}
		clean, err := stripAVIFMetadata(data)
		if err != nil {
			return processed{}, err
		}
		return processed{data: clean, width: w, height: h}, nil
	}
	layout, err := inspectRaster(mime, data)
	if err != nil {
		return processed{}, err
	}
	release, err := acquireDecode(ctx, uploadSlots)
	if err != nil {
		return processed{}, err
	}
	defer release()
	out := processed{width: layout.w, height: layout.h}
	var img image.Image
	switch {
	case mime == "image/jpeg":
		if img, err = decodeStill(mime, data); err != nil {
			return processed{}, errUndecodable
		}
		img = capSide(orient(img, jpegOrientation(data)), maxStoredSide)
		if out.data, err = encodeRaster(img, "jpeg"); err != nil {
			return processed{}, err
		}
		out.width, out.height = img.Bounds().Dx(), img.Bounds().Dy()
	case mime == "image/png" && !layout.animated:
		if img, err = decodeStill(mime, data); err != nil {
			return processed{}, errUndecodable
		}
		img = capSide(img, maxStoredSide)
		if out.data, err = encodeRaster(img, "png"); err != nil {
			return processed{}, err
		}
		out.width, out.height = img.Bounds().Dx(), img.Bounds().Dy()
	case mime == "image/png": // APNG: re-encoding would keep only the default image
		if out.data, err = stripAPNG(data); err != nil {
			return processed{}, errUndecodable
		}
		if img, err = decodeStill(mime, out.data); err != nil {
			return processed{}, errUndecodable
		}
	case mime == "image/gif":
		if out.data, err = stripGIFMetadata(data); err != nil {
			return processed{}, errUndecodable
		}
		if img, err = decodeStill(mime, out.data); err != nil {
			return processed{}, errUndecodable
		}
	case mime == "image/webp":
		if out.data, err = stripWebPMetadata(data); err != nil {
			return processed{}, errUndecodable
		}
		still := out.data
		if layout.animated { // x/image cannot decode animations: validate (and placeholder) the first frame
			if still, err = webpFirstFrame(out.data); err != nil {
				return processed{}, errUndecodable
			}
		}
		if img, err = decodeStill(mime, still); err != nil {
			return processed{}, errUndecodable
		}
	default:
		return processed{}, errUndecodable
	}
	// Width and height are the stored canvas (GIF logical screen, APNG IHDR, WebP canvas; the first frame may be
	// smaller) or, for re-encoded images, the oriented and capped size.
	out.placeholder = blurhashOf(img)
	return out, nil
}

var errUndecodable = errors.New("media: the image could not be decoded")
