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
	"sync/atomic"
	"time"

	"webster/server/internal/platform/ratelimit"
	"webster/server/internal/platform/storage"
)

// Image variants for getAssetContent (ADR-0843 §2, bounded by ADR-0848). The query (w, h, fit, format, dpr; validated
// by the router) is normalised to a small set of variants: the pixel width ceil(w·dpr) is rounded up to the D-13.5
// bucket list (plus 1200 for Open Graph images, extended to 4096), an explicit height is kept as an aspect ratio
// snapped to a fixed list (variantRatios), nothing is ever upscaled, and a PNG is never rendered from an opaque JPEG.
//
// The shapes the renderers and the share module ask for (a width alone in the source format; a square or the Open
// Graph 1200×630 crop) are "standard" and stored at `<storage_key>.v/<w>x<h>-<mode>.<format>`; at most 15 exist per
// asset. Every other shape is "extra": stored under `<storage_key>.v/x/`, at most maxExtraVariants per asset, after
// which the original is delivered. Each cache miss also spends one unit of the caller's media_render budget
// (anonymous callers: per IP); past it the original is delivered. Renders run under their own decode slots, so they
// never delay uploads. A rendered variant is only kept if the original still exists after it was stored, so an
// erasure or the asset GC that ran during the render cannot leave it behind.
//
// Variants live next to the original (owner-prefix erasure and the asset GC remove them) and are delivered exactly
// like it: through the access check, as a signed URL or the public CDN URL.

var widthBuckets = []int{160, 240, 320, 480, 640, 750, 828, 1080, 1200, 1280, 1536, 2048, 3072, 4096}

// variantRatios are the height/width ratios a variant may have: common photo, video and card shapes, 1:1 and the
// Open Graph card (1200×630 = 0.525).
var variantRatios = []float64{0.25, 1.0 / 3, 0.4, 0.5, 0.525, 0.5625, 0.6, 2.0 / 3, 0.75, 0.8, 1, 1.25, 4.0 / 3, 1.5,
	16.0 / 9, 2, 2.5, 3, 4}

// maxExtraVariants bounds the non-standard variants stored per asset.
const maxExtraVariants = 16

func snapBucket(px int) int {
	for _, b := range widthBuckets {
		if b >= px {
			return b
		}
	}
	return widthBuckets[len(widthBuckets)-1]
}

// snapRatio returns the variantRatios entry closest to r (in log space, so 2:1 and 1:2 are treated alike).
func snapRatio(r float64) float64 {
	best, bd := 1.0, math.Inf(1)
	for _, c := range variantRatios {
		if d := math.Abs(math.Log(r / c)); d < bd {
			best, bd = c, d
		}
	}
	return best
}

// variantSpec is a normalised variant request.
type variantSpec struct {
	W, H   int
	Crop   bool   // fit=cover with both dimensions: centred crop to exactly W×H
	Format string // jpeg | png | auto (auto: WebP sources become JPEG when opaque, else PNG)
	Extra  bool   // not a standard shape (see the package comment): counted against maxExtraVariants
}

func (s variantSpec) key(a Asset) string {
	mode := "fit"
	if s.Crop {
		mode = "crop"
	}
	dir := ".v/"
	if s.Extra {
		dir = ".v/x/"
	}
	return fmt.Sprintf("%s%s%dx%d-%s.%s", a.StorageKey, dir, s.W, s.H, mode, s.Format)
}

func extraPrefix(a Asset) string { return a.StorageKey + ".v/x/" }

// animatedMarker is stored for animated sources (GIF, APNG, WebP), which are always delivered as the original.
func animatedMarker(a Asset) string { return a.StorageKey + ".v/animated" }

// sourceFormat is the output format of `format=auto` for a source type.
func sourceFormat(mime string) string {
	switch mime {
	case "image/jpeg":
		return "jpeg"
	case "image/png", "image/gif":
		return "png"
	}
	return "auto" // WebP: decided by opacity at render time
}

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
	srcFormat := sourceFormat(a.Mime)
	format := q.Get("format")
	switch {
	case format == "png" && a.Mime == "image/jpeg":
		format = "jpeg" // a PNG of an opaque photo is several times larger and no better
	case format == "jpeg", format == "png":
	default:
		format = srcFormat // webp/avif cannot be encoded in pure Go; the source family is kept (ADR-0843)
	}
	fit := q.Get("fit")
	if fit == "" {
		fit = "cover"
	}
	px := func(v int) int { return int(math.Ceil(float64(v) * dpr)) }
	s := variantSpec{Format: format}
	standard := false
	switch {
	case qw > 0 && qh > 0:
		ratio := snapRatio(float64(px(qh)) / float64(px(qw)))
		bw := snapBucket(px(qw))
		bh := int(math.Round(float64(bw) * ratio))
		if fit == "cover" {
			f := math.Min(1, math.Min(float64(iw)/float64(bw), float64(ih)/float64(bh)))
			s.W, s.H, s.Crop = int(math.Round(float64(bw)*f)), int(math.Round(float64(bh)*f)), true
			standard = ratio == 1 || ratio == 0.525
		} else {
			f := math.Min(1, math.Min(float64(bw)/float64(iw), float64(bh)/float64(ih)))
			s.W, s.H = int(math.Round(float64(iw)*f)), int(math.Round(float64(ih)*f))
		}
	case qw > 0:
		s.W = min(snapBucket(px(qw)), iw)
		s.H = int(math.Round(float64(ih) * float64(s.W) / float64(iw)))
		standard = true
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
	if s.W == iw && s.H == ih && !s.Crop && format == srcFormat {
		return variantSpec{}, false
	}
	s.Extra = !standard || format != srcFormat
	return s, true
}

var (
	errAnimated = errors.New("media: animated image")
	// errAssetGone: the original was removed (erasure, asset GC) while a variant was rendered.
	errAssetGone = errors.New("media: the asset was removed")
)

// variantRenderedHook (tests only) runs after a variant has been rendered and before it is stored, while the render
// holds its decode slot.
var variantRenderedHook atomic.Pointer[func(key string)]

// renderAllowed spends one unit of the caller's media_render budget (fails open when Valkey is unavailable, like
// the other non-critical classes).
func (m *Module) renderAllowed(ctx context.Context) bool {
	if m.d.Limiter == nil {
		return true
	}
	subject, anonymous := ratelimit.Subject(ctx, false)
	res, _ := m.d.Limiter.Allow(ctx, "media_render", subject, anonymous)
	return res.Allowed
}

// ensureVariant returns the storage key of the variant, rendering and storing it when missing. original=true means
// the original must be delivered (animated source, extra-variant cap or render budget reached).
func (m *Module) ensureVariant(ctx context.Context, a Asset, s variantSpec) (key string, original bool, err error) {
	key = s.key(a)
	st := m.d.Storage
	if ok, err := st.Exists(ctx, key); err != nil || ok {
		return key, false, err
	}
	if animatable(a.Mime) {
		if ok, err := st.Exists(ctx, animatedMarker(a)); err != nil || ok {
			return key, ok, err
		}
	}
	if s.Extra {
		n, err := st.CountPrefix(ctx, extraPrefix(a), maxExtraVariants)
		if err != nil {
			return key, false, err
		}
		if n >= maxExtraVariants {
			return key, true, nil
		}
	}
	if !m.renderAllowed(ctx) {
		return key, true, nil
	}
	v, err, _ := m.flight.Do(key, func() (any, error) {
		// Detached from the request: other requests may be waiting for the same variant.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 60*time.Second)
		defer cancel()
		if ok, err := st.Exists(ctx, key); err != nil || ok {
			return false, err
		}
		release, err := acquireDecode(ctx, variantSlots)
		if err != nil {
			return false, err
		}
		defer release()
		data, mime, err := m.renderVariant(ctx, a, s)
		if h := variantRenderedHook.Load(); h != nil {
			(*h)(key)
		}
		if errors.Is(err, errAnimated) {
			return true, m.storeVariant(ctx, a, animatedMarker(a), []byte("1"), "text/plain")
		}
		if err != nil {
			return false, err
		}
		return false, m.storeVariant(ctx, a, key, data, mime)
	})
	if err != nil {
		return "", false, err
	}
	return key, v.(bool), nil
}

// storeVariant stores a rendered variant (or marker) next to the original, then checks that the original still
// exists: an erasure (DeletePrefix of the owner) or the asset GC (original, then the .v/ prefix) that listed the
// objects before this Put would otherwise leave the variant behind for good. Erasure deletes the original before its
// second listing and the GC before its only one, so the check sees the original gone whenever the Put came too late.
func (m *Module) storeVariant(ctx context.Context, a Asset, key string, data []byte, mime string) error {
	st := m.d.Storage
	if err := st.Put(ctx, key, bytes.NewReader(data), int64(len(data)), mime); err != nil {
		return err
	}
	ok, err := st.Exists(ctx, a.StorageKey)
	if err == nil && ok {
		return nil
	}
	if derr := st.Delete(ctx, key); derr != nil && err == nil {
		err = derr
	}
	if err != nil {
		return err
	}
	return errAssetGone
}

func (m *Module) renderVariant(ctx context.Context, a Asset, s variantSpec) ([]byte, string, error) {
	rc, err := m.d.Storage.Get(ctx, a.StorageKey)
	if errors.Is(err, storage.ErrNotFound) {
		return nil, "", errAssetGone
	}
	if err != nil {
		return nil, "", err
	}
	data, err := io.ReadAll(io.LimitReader(rc, kindLimit["image"]+1))
	rc.Close()
	if err != nil {
		return nil, "", err
	}
	layout, err := inspectRaster(a.Mime, data)
	if err != nil {
		return nil, "", err
	}
	if layout.animated {
		return nil, "", errAnimated
	}
	img, err := decodeStill(a.Mime, data)
	if err != nil {
		return nil, "", errUndecodable
	}
	if s.Crop {
		img = cropScale(img, s.W, s.H)
	} else {
		img = scaleTo(img, s.W, s.H)
	}
	format := s.Format
	if format == "auto" {
		format = "png"
		if opaque(img) {
			format = "jpeg"
		}
	}
	out, err := encodeRaster(img, format)
	if err != nil {
		return nil, "", err
	}
	return out, "image/" + format, nil
}

// Cache-Control of delivered objects. Asset bytes never change for an id, but a public asset can still be taken
// down (moderation, a suspended or deleting owner, re-scoping): shared caches may keep a public object no longer than
// the redirect that leads to it (PublicRedirectMaxAge, ADR-0822), and never as `immutable`. Non-public objects may
// only be kept privately, at most as long as the signed URL lives.
var publicObjectCache = fmt.Sprintf("public, max-age=%d", int(PublicRedirectMaxAge.Seconds()))

const privateObjectCache = "private, max-age=600"

func objectSignOpts(a Asset, contentType string) storage.SignOpts {
	cc := privateObjectCache
	if a.Scope == "public" {
		cc = publicObjectCache
	}
	o := storage.SignOpts{ContentType: contentType, CacheControl: cc}
	if a.Kind != "image" {
		// Non-image uploads are never rendered inline from object storage (S2-7, ADR-0827+).
		o.ContentDisposition = `attachment; filename="` + a.ID + `"`
	}
	return o
}
