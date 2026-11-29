package media

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"strconv"
	"time"

	"webster/server/internal/platform/storage"
)

// Image variants for getAssetContent (ADR-0843 §2). The query (w, h, fit, format, dpr; validated by the router) is
// normalised to a small, bounded set of variants: the pixel width ceil(w·dpr) is rounded up to the D-13.5 bucket
// list (plus 1200 for Open Graph images, extended to 4096), an explicit height is kept as an aspect ratio quantised
// to 1/40 in [0.25, 4], and nothing
// is ever upscaled. A variant is rendered once (singleflight per key, decode slots), stored next to the original
// under `<storage_key>.v/…` (so the owner-prefix erasure and the asset GC remove it) and delivered exactly like the
// original: through the access check, as a signed URL or the public CDN URL.

var widthBuckets = []int{160, 240, 320, 480, 640, 750, 828, 1080, 1200, 1280, 1536, 2048, 3072, 4096}

func snapBucket(px int) int {
	for _, b := range widthBuckets {
		if b >= px {
			return b
		}
	}
	return widthBuckets[len(widthBuckets)-1]
}

// variantSpec is a normalised variant request.
type variantSpec struct {
	W, H   int
	Crop   bool   // fit=cover with both dimensions: centred crop to exactly W×H
	Format string // jpeg | png | auto (auto: the source family; WebP sources become JPEG when opaque, else PNG)
}

func (s variantSpec) key(a Asset) string {
	mode := "fit"
	if s.Crop {
		mode = "crop"
	}
	return fmt.Sprintf("%s.v/%dx%d-%s.%s", a.StorageKey, s.W, s.H, mode, s.Format)
}

// animatedMarker is stored for animated GIFs, which are always delivered as the original.
func animatedMarker(a Asset) string { return a.StorageKey + ".v/animated" }

// planVariant returns the variant for a query, ok=false when the original should be delivered.
func planVariant(q url.Values, a Asset) (variantSpec, bool) {
	if a.Kind != "image" || !decodable(a.Mime) || a.Width == nil || a.Height == nil || *a.Width <= 0 || *a.Height <= 0 {
		return variantSpec{}, false
	}
	iw, ih := *a.Width, *a.Height
	qw, _ := strconv.Atoi(q.Get("w"))
	qh, _ := strconv.Atoi(q.Get("h"))
	dpr := 1.0
	if d, err := strconv.ParseFloat(q.Get("dpr"), 64); err == nil && !math.IsNaN(d) {
		dpr = math.Max(1, math.Min(3, d))
	}
	format := q.Get("format")
	srcFormat := map[string]string{"image/jpeg": "jpeg", "image/png": "png"}[a.Mime]
	switch format {
	case "jpeg", "png":
	default:
		format = "auto" // webp/avif cannot be encoded in pure Go; the source family is kept (ADR-0843)
		if srcFormat != "" {
			format = srcFormat
		}
	}
	fit := q.Get("fit")
	if fit == "" {
		fit = "cover"
	}
	px := func(v int) int { return int(math.Ceil(float64(v) * dpr)) }
	s := variantSpec{Format: format}
	switch {
	case qw > 0 && qh > 0:
		ratio := float64(px(qh)) / float64(px(qw))
		ratio = math.Max(0.25, math.Min(4, math.Round(ratio*40)/40))
		bw := snapBucket(px(qw))
		bh := int(math.Round(float64(bw) * ratio))
		if fit == "cover" {
			f := math.Min(1, math.Min(float64(iw)/float64(bw), float64(ih)/float64(bh)))
			s.W, s.H, s.Crop = int(math.Round(float64(bw)*f)), int(math.Round(float64(bh)*f)), true
		} else {
			f := math.Min(1, math.Min(float64(bw)/float64(iw), float64(bh)/float64(ih)))
			s.W, s.H = int(math.Round(float64(iw)*f)), int(math.Round(float64(ih)*f))
		}
	case qw > 0:
		s.W = min(snapBucket(px(qw)), iw)
		s.H = int(math.Round(float64(ih) * float64(s.W) / float64(iw)))
	case qh > 0:
		s.H = min(snapBucket(px(qh)), ih)
		s.W = int(math.Round(float64(iw) * float64(s.H) / float64(ih)))
	default:
		s.W, s.H = iw, ih
	}
	s.W, s.H = max(1, s.W), max(1, s.H)
	if s.Crop && s.W*ih == s.H*iw {
		s.Crop = false // same aspect: a plain resize
	}
	if s.W == iw && s.H == ih && !s.Crop && (format == srcFormat || format == "auto") {
		return variantSpec{}, false
	}
	return s, true
}

var errAnimated = errors.New("media: animated image")

// ensureVariant returns the storage key of the variant, rendering and storing it when missing. original=true means
// the original must be delivered (animated GIF).
func (m *Module) ensureVariant(ctx context.Context, a Asset, s variantSpec) (key string, original bool, err error) {
	key = s.key(a)
	v, err, _ := m.flight.Do(key, func() (any, error) {
		// Detached from the request: other requests may be waiting for the same variant.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 60*time.Second)
		defer cancel()
		if ok, err := m.d.Storage.Exists(ctx, key); err != nil || ok {
			return false, err
		}
		if a.Mime == "image/gif" {
			if ok, err := m.d.Storage.Exists(ctx, animatedMarker(a)); err != nil || ok {
				return ok, err
			}
		}
		release, err := acquireDecode(ctx)
		if err != nil {
			return false, err
		}
		defer release()
		data, mime, err := m.renderVariant(ctx, a, s)
		if errors.Is(err, errAnimated) {
			return true, m.d.Storage.Put(ctx, animatedMarker(a), bytes.NewReader([]byte("1")), 1, "text/plain")
		}
		if err != nil {
			return false, err
		}
		return false, m.d.Storage.Put(ctx, key, bytes.NewReader(data), int64(len(data)), mime)
	})
	if err != nil {
		return "", false, err
	}
	return key, v.(bool), nil
}

func (m *Module) renderVariant(ctx context.Context, a Asset, s variantSpec) ([]byte, string, error) {
	rc, err := m.d.Storage.Get(ctx, a.StorageKey)
	if err != nil {
		return nil, "", err
	}
	data, err := io.ReadAll(io.LimitReader(rc, kindLimit["image"]+1))
	rc.Close()
	if err != nil {
		return nil, "", err
	}
	if a.Mime == "image/gif" {
		if _, frames, err := stripGIFMetadata(data); err == nil && frames > 1 {
			return nil, "", errAnimated
		}
	}
	img, err := decodeRaster(a.Mime, data)
	if err != nil {
		if !errors.Is(err, errTooLarge) {
			err = errUndecodable
		}
		return nil, "", err
	}
	if s.Crop {
		img = cropScale(img, s.W, s.H)
	} else {
		img = scaleTo(img, s.W, s.H)
	}
	format := s.Format
	if format == "auto" {
		format = "png"
		if a.Mime == "image/webp" && opaque(img) {
			format = "jpeg"
		}
	}
	out, err := encodeRaster(img, format)
	if err != nil {
		return nil, "", err
	}
	return out, "image/" + format, nil
}

// Cache-Control of delivered objects: asset bytes never change for an id (a new upload is a new id), so public
// objects are immutable for as long as their URL is valid; non-public objects may only be kept privately, at most
// as long as the signed URL lives.
const (
	publicObjectCache  = "public, max-age=604800, immutable"
	privateObjectCache = "private, max-age=600"
)

func objectSignOpts(a Asset, contentType string) storage.SignOpts {
	cc := privateObjectCache
	if a.Scope == "public" {
		cc = publicObjectCache
	}
	return storage.SignOpts{ContentType: contentType, CacheControl: cc}
}
