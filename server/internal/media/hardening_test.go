package media_test

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"image/color/palette"
	"image/gif"
	"image/png"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/image/webp"

	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/config"
	"webster/server/internal/platform/storage"
	"webster/server/internal/testkit"
)

// Regression tests for the second Q2 hardening pass (ADR-0848): WebP/APNG frame guards and animation, MP4 metadata,
// bounded variant shapes and render budget, separate decode capacity for uploads, and variants written back after an
// erasure or GC.

// ---------------------------------------------------------------------------------------------------------------
// WebP fixtures
// ---------------------------------------------------------------------------------------------------------------

// bitWriter writes LSB-first bit fields (the VP8L bit order).
type bitWriter struct {
	buf []byte
	acc uint64
	n   uint
}

func (b *bitWriter) write(v uint64, bits uint) {
	b.acc |= v << b.n
	b.n += bits
	for b.n >= 8 {
		b.buf = append(b.buf, byte(b.acc))
		b.acc >>= 8
		b.n -= 8
	}
}

func (b *bitWriter) bytes() []byte {
	if b.n > 0 {
		b.buf = append(b.buf, byte(b.acc))
		b.acc, b.n = 0, 0
	}
	return b.buf
}

// vp8lSolid is a VP8L (lossless WebP) bitstream of a w×h image of one colour. Every prefix code has a single symbol,
// so the pixels take zero bits: a 16384×16384 image is 18 bytes, the shape of a decompression bomb.
func vp8lSolid(w, h int, c color.NRGBA) []byte {
	var b bitWriter
	b.write(0x2f, 8)
	b.write(uint64(w-1), 14)
	b.write(uint64(h-1), 14)
	alpha := uint64(0)
	if c.A != 255 {
		alpha = 1
	}
	b.write(alpha, 1)
	b.write(0, 3)                                        // version
	b.write(0, 1)                                        // no transform
	b.write(0, 1)                                        // no colour cache
	b.write(0, 1)                                        // no meta prefix codes
	for _, sym := range []uint8{c.G, c.R, c.B, c.A, 0} { // green, red, blue, alpha, distance
		b.write(1, 1) // simple code
		b.write(0, 1) // one symbol
		b.write(1, 1) // 8-bit symbol
		b.write(uint64(sym), 8)
	}
	return b.bytes()
}

func riffChunk(id string, data []byte) []byte {
	c := []byte(id)
	c = binary.LittleEndian.AppendUint32(c, uint32(len(data)))
	c = append(c, data...)
	if len(data)%2 == 1 {
		c = append(c, 0)
	}
	return c
}

func webpFile(chunks ...[]byte) []byte {
	var body []byte
	for _, c := range chunks {
		body = append(body, c...)
	}
	out := []byte("RIFF")
	out = binary.LittleEndian.AppendUint32(out, uint32(4+len(body)))
	out = append(out, "WEBP"...)
	return append(out, body...)
}

func u24(v int) []byte { return []byte{byte(v), byte(v >> 8), byte(v >> 16)} }

// vp8x is a VP8X chunk: flags (0x20 ICC, 0x10 alpha, 0x08 EXIF, 0x04 XMP, 0x02 animation) and the canvas size.
func vp8x(flags byte, w, h int) []byte {
	p := []byte{flags, 0, 0, 0}
	p = append(p, u24(w-1)...)
	p = append(p, u24(h-1)...)
	return riffChunk("VP8X", p)
}

// anmf is one animation frame at (x, y) (even) of size w×h whose frame data are chunks.
func anmf(x, y, w, h int, chunks ...[]byte) []byte {
	p := append(append(append(append(u24(x/2), u24(y/2)...), u24(w-1)...), u24(h-1)...), u24(100)...)
	p = append(p, 0)
	for _, c := range chunks {
		p = append(p, c...)
	}
	return riffChunk("ANMF", p)
}

var (
	nRed   = color.NRGBA{R: 255, A: 255}
	nGreen = color.NRGBA{G: 255, A: 255}
	nBlue  = color.NRGBA{B: 255, A: 255}
)

// animatedWebP is a 64×64 canvas with three 32×32 frames, an EXIF chunk and an unknown chunk inside a frame.
func animatedWebP() []byte {
	return webpFile(
		vp8x(0x02|0x08, 64, 64),
		riffChunk("ANIM", []byte{0, 0, 0, 0, 0, 0}),
		anmf(0, 0, 32, 32, riffChunk("VP8L", vp8lSolid(32, 32, nRed))),
		anmf(32, 0, 32, 32, riffChunk("SECR", []byte("SECRET-IN-FRAME")), riffChunk("VP8L", vp8lSolid(32, 32, nGreen))),
		anmf(0, 32, 32, 32, riffChunk("VP8L", vp8lSolid(32, 32, nBlue))),
		riffChunk("EXIF", exifTIFF(1)),
	)
}

func uploadTimed(t *testing.T, u *testkit.User, name string, data []byte) (*testkit.Response, time.Duration, uint64) {
	t.Helper()
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	start := time.Now()
	r := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, name, data)
	d := time.Since(start)
	runtime.ReadMemStats(&after)
	return r, d, after.TotalAlloc - before.TotalAlloc
}

// A 1×1 VP8X canvas in front of a 16384×16384 VP8L bitstream (a 56-byte upload) was fully decoded: x/image v0.28
// takes the canvas size from VP8X and never compares it with the frame.
func TestUploadWebPFrameBomb(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()

	bomb := webpFile(vp8x(0, 1, 1), riffChunk("VP8L", vp8lSolid(16384, 16384, nRed)))
	if cfg, err := webp.DecodeConfig(bytes.NewReader(bomb)); err != nil || cfg.Width != 1 || cfg.Height != 1 {
		t.Fatalf("fixture: the header must claim 1×1: %v %v", cfg, err)
	}
	r, d, alloc := uploadTimed(t, u, "bomb.webp", bomb)
	r.ExpectError(http.StatusUnprocessableEntity, "not_supported")
	if d > 5*time.Second || alloc > 64<<20 { // the full decode took 19 s and ~1.2 GB
		t.Errorf("the bomb was decoded: %v, %d MB allocated", d, alloc>>20)
	}

	// The same inside an animation frame.
	frameBomb := webpFile(vp8x(0x02, 64, 64), riffChunk("ANIM", make([]byte, 6)),
		anmf(0, 0, 64, 64, riffChunk("VP8L", vp8lSolid(16384, 16384, nRed))))
	r, d, alloc = uploadTimed(t, u, "frame.webp", frameBomb)
	r.ExpectError(http.StatusUnprocessableEntity, "not_supported")
	if d > 5*time.Second || alloc > 64<<20 {
		t.Errorf("the frame bomb was decoded: %v, %d MB allocated", d, alloc>>20)
	}

	// Frames that do not match their canvas are malformed.
	u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "m.webp",
		webpFile(vp8x(0, 64, 64), riffChunk("VP8L", vp8lSolid(65, 64, nRed)))).
		ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")
	u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "o.webp",
		webpFile(vp8x(0x02, 64, 64), riffChunk("ANIM", make([]byte, 6)),
			anmf(48, 0, 32, 32, riffChunk("VP8L", vp8lSolid(32, 32, nRed))))).
		ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")

	// A well-formed lossless WebP (simple and extended) is still accepted and decodes.
	for name, f := range map[string][]byte{
		"simple.webp":   webpFile(riffChunk("VP8L", vp8lSolid(64, 48, nGreen))),
		"extended.webp": webpFile(vp8x(0, 64, 48), riffChunk("VP8L", vp8lSolid(64, 48, nGreen))),
	} {
		if _, err := webp.Decode(bytes.NewReader(f)); err != nil {
			t.Fatalf("fixture %s: %v", name, err)
		}
		m := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, name, f).Expect(http.StatusCreated).Map()
		if m["width"].(float64) != 64 || m["height"].(float64) != 48 || m["placeholder"] == nil {
			t.Errorf("%s: %v", name, m)
		}
	}
}

// Animated WebP was accepted on main and rejected (415) by the first pass, which decoded every WebP with x/image
// (no ANIM support). It is stored stripped, sized by its canvas, and delivered as the original.
func TestUploadAnimatedWebP(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	src := animatedWebP()
	r := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "anim.webp", src).Expect(http.StatusCreated).Map()
	if r["mime"] != "image/webp" || r["width"].(float64) != 64 || r["height"].(float64) != 64 {
		t.Fatalf("animated webp: %v", r)
	}
	id := r["id"].(string)
	body, _ := storedBytes(t, u, id)
	mustNotContain(t, "animated webp", body, "SECRETCAM", "SECRET-IN-FRAME", "EXIF", "SECR")
	if !bytes.Contains(body, []byte("ANIM")) || bytes.Count(body, []byte("ANMF")) != 3 || bytes.Count(body, []byte("VP8L")) != 3 {
		t.Fatal("animation frames were not kept")
	}
	if body[20]&0x02 == 0 || body[20]&0x08 != 0 {
		t.Errorf("VP8X flags %08b: animation must stay, EXIF must be cleared", body[20])
	}
	if int(binary.LittleEndian.Uint32(body[4:8])) != len(body)-8 {
		t.Error("RIFF size not updated")
	}
	o := u.Get("/v1/media/" + id + "/content").Expect(http.StatusFound).Header.Get("Location")
	for i := 0; i < 2; i++ {
		v := u.Get("/v1/media/" + id + "/content?w=16").Expect(http.StatusFound).Header.Get("Location")
		if locationKey(t, v) != locationKey(t, o) {
			t.Fatal("animated webp must be delivered as the original")
		}
	}
}

// gifFrames is a w×h GIF whose single LZW-coded frame is repeated n times (one encode, n frames on the wire).
func gifFrames(t *testing.T, w, h, n int) []byte {
	t.Helper()
	p := image.NewPaletted(image.Rect(0, 0, w, h), palette.Plan9)
	var b bytes.Buffer
	if err := gif.Encode(&b, p, nil); err != nil {
		t.Fatal(err)
	}
	raw := b.Bytes()
	i := 13
	if raw[10]&0x80 != 0 {
		i += 3 << (int(raw[10]&7) + 1)
	}
	frame := raw[i : len(raw)-1] // image descriptor (and table) + LZW data, without the trailer
	out := append([]byte{}, raw[:i]...)
	for k := 0; k < n; k++ {
		out = append(out, frame...)
	}
	return append(out, 0x3B)
}

// A GIF is decoded frame by frame (gif.Decode reads every frame even when it keeps only the first): the pixel guard
// must bound the sum over all frames, not only the logical screen.
func TestUploadGIFFrameBudget(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	bomb := gifFrames(t, 2000, 2000, 70) // 280 MP of frames on a 4 MP screen
	if len(bomb) > 20<<20 {
		t.Fatalf("fixture is %d bytes", len(bomb))
	}
	u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "frames.gif", bomb).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "ok.gif", gifFrames(t, 200, 200, 20)).Expect(http.StatusCreated)
}

// ---------------------------------------------------------------------------------------------------------------
// APNG
// ---------------------------------------------------------------------------------------------------------------

func zRows(w, h int, c color.NRGBA) []byte {
	var z bytes.Buffer
	zw := zlib.NewWriter(&z)
	row := make([]byte, 1+4*w)
	for x := 0; x < w; x++ {
		copy(row[1+4*x:], []byte{c.R, c.G, c.B, c.A})
	}
	for y := 0; y < h; y++ {
		_, _ = zw.Write(row)
	}
	_ = zw.Close()
	return z.Bytes()
}

func fcTL(seq, w, h, x, y int) []byte {
	var b []byte
	for _, v := range []int{seq, w, h, x, y} {
		b = binary.BigEndian.AppendUint32(b, uint32(v))
	}
	return append(b, 0, 1, 0, 10, 0, 0) // delay 1/10 s, dispose none, blend source
}

// apng is a 32×32 RGBA APNG with three frames (the default image is frame 0), a tEXt and an eXIf chunk. frameW is
// the width of the last frame (32 for a valid file).
func apng(frameW int) []byte {
	var out bytes.Buffer
	out.WriteString("\x89PNG\r\n\x1a\n")
	ihdr := binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint32(nil, 32), 32)
	pngChunk(&out, "IHDR", append(ihdr, 8, 6, 0, 0, 0))
	pngChunk(&out, "acTL", append(binary.BigEndian.AppendUint32(nil, 3), 0, 0, 0, 0))
	pngChunk(&out, "tEXt", []byte("Comment\x00SECRET-APNG-TEXT"))
	pngChunk(&out, "fcTL", fcTL(0, 32, 32, 0, 0))
	pngChunk(&out, "IDAT", zRows(32, 32, nRed))
	pngChunk(&out, "fcTL", fcTL(1, 32, 32, 0, 0))
	pngChunk(&out, "fdAT", append(binary.BigEndian.AppendUint32(nil, 2), zRows(32, 32, nGreen)...))
	pngChunk(&out, "fcTL", fcTL(3, frameW, 32, 0, 0))
	pngChunk(&out, "fdAT", append(binary.BigEndian.AppendUint32(nil, 4), zRows(frameW, 32, nBlue)...))
	pngChunk(&out, "eXIf", exifTIFF(1))
	pngChunk(&out, "IEND", nil)
	return out.Bytes()
}

// APNG uploads lost their animation (png.Decode/Encode keeps only the default image), on main and after the first
// pass. They are now stripped at chunk level.
func TestUploadAPNGKeepsAnimation(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	src := apng(32)
	if _, err := png.Decode(bytes.NewReader(src)); err != nil {
		t.Fatalf("fixture: %v", err)
	}
	r := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "a.png", src).Expect(http.StatusCreated).Map()
	if r["width"].(float64) != 32 || r["height"].(float64) != 32 || r["placeholder"] == nil {
		t.Fatalf("apng: %v", r)
	}
	id := r["id"].(string)
	body, _ := storedBytes(t, u, id)
	mustNotContain(t, "apng", body, "SECRET-APNG-TEXT", "SECRETCAM", "tEXt", "eXIf")
	if !bytes.Contains(body, []byte("acTL")) || bytes.Count(body, []byte("fcTL")) != 3 || bytes.Count(body, []byte("fdAT")) != 2 {
		t.Fatal("APNG animation chunks were not kept")
	}
	if _, err := png.Decode(bytes.NewReader(body)); err != nil {
		t.Fatalf("stored apng: %v", err)
	}
	o := u.Get("/v1/media/" + id + "/content").Expect(http.StatusFound).Header.Get("Location")
	v := u.Get("/v1/media/" + id + "/content?w=16").Expect(http.StatusFound).Header.Get("Location")
	if locationKey(t, v) != locationKey(t, o) {
		t.Fatal("an APNG must be delivered as the original (a resized default image drops the animation)")
	}
	// A frame larger than the canvas is malformed.
	u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "b.png", apng(64)).
		ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")
}

// ---------------------------------------------------------------------------------------------------------------
// MP4 / M4A metadata
// ---------------------------------------------------------------------------------------------------------------

// mp4WithMetadata builds an ISO BMFF movie with location / comment metadata in moov/udta, moov/meta (iTunes ilst),
// trak/udta and a top-level uuid (XMP) box. The media data is opaque to the server.
func mp4WithMetadata(brand string) []byte {
	loc := "+37.5665+126.9780/"
	xyz := box("\xa9xyz", u16(len(loc)), u16(0x15c7), []byte(loc))
	cmt := box("\xa9cmt", u16(len("SECRET-UDTA-COMMENT")), u16(0x15c7), []byte("SECRET-UDTA-COMMENT"))
	meta := box("meta", full(0, 0),
		box("hdlr", full(0, 0), u32(0), []byte("mdir"), []byte("appl"), make([]byte, 8), []byte{0}),
		box("ilst", box("\xa9cmt", box("data", u32(1), u32(0), []byte("SECRET-ILST-COMMENT")))))
	trak := box("trak", box("tkhd", full(0, 3), make([]byte, 80)), box("udta", box("\xa9nam", []byte("SECRET-TRACK-NAME"))))
	moov := box("moov", box("mvhd", full(0, 0), make([]byte, 96)), trak, box("udta", xyz, cmt), meta)
	uuid := box("uuid", []byte("\xbe\x7a\xcf\xcb\x97\xa9\x42\xe8\x9c\x71\x99\x94\x91\xe3\xaf\xac"), []byte("SECRET-UUID-XMP"))
	ftyp := box("ftyp", []byte(brand), u32(512), []byte(brand+"mp41"))
	return append(append(append(ftyp, moov...), uuid...), box("mdat", []byte("MEDIA-SAMPLE-DATA-0123"))...)
}

var mp4Secrets = []string{"+37.5665", "SECRET-UDTA-COMMENT", "SECRET-ILST-COMMENT", "SECRET-TRACK-NAME", "SECRET-UUID-XMP"}

// Video and audio MP4 uploads kept GPS location (©xyz) and comments: only images were processed.
func TestUploadMP4StripsMetadata(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	for _, c := range []struct{ brand, mime string }{{"isom", "video/mp4"}, {"M4A ", "audio/mp4"}} {
		src := mp4WithMetadata(c.brand)
		r := u.Upload("/v1/media", map[string]string{"purpose": "message"}, "v.mp4", src).Expect(http.StatusCreated).Map()
		if r["mime"] != c.mime {
			t.Fatalf("mime %v", r["mime"])
		}
		body, _ := storedBytes(t, u, r["id"].(string))
		mustNotContain(t, c.mime, body, mp4Secrets...)
		if len(body) != len(src) || !bytes.HasSuffix(body, box("mdat", []byte("MEDIA-SAMPLE-DATA-0123"))) {
			t.Fatalf("%s: layout or media data changed (%d vs %d bytes)", c.mime, len(body), len(src))
		}
		if !bytes.Contains(body, []byte("mvhd")) || !bytes.Contains(body, []byte("tkhd")) {
			t.Fatal("movie structure removed")
		}
	}
	// A truncated box structure is refused rather than stored unchecked.
	bad := mp4WithMetadata("isom")
	binary.BigEndian.PutUint32(bad[len(box("ftyp", []byte("isom"), u32(512), []byte("isommp41"))):], 1<<30)
	u.Upload("/v1/media", map[string]string{"purpose": "message"}, "b.mp4", bad).
		ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")

	// A real file written by ffmpeg (as phones do: ©xyz in moov/udta), when ffmpeg is installed.
	ff, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Log("ffmpeg not installed; skipping the ffmpeg fixture")
		return
	}
	out := filepath.Join(t.TempDir(), "v.mp4")
	cmd := exec.Command(ff, "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=0.2", "-c:v", "mpeg4",
		"-metadata", "location=+37.5665+126.9780/", "-metadata", "comment=SECRET-VIDEO-COMMENT",
		"-movflags", "+use_metadata_tags", out)
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg: %v %s", err, b)
	}
	src, err := os.ReadFile(out)
	if err != nil || !bytes.Contains(src, []byte("SECRET-VIDEO-COMMENT")) || !bytes.Contains(src, []byte("+37.5665")) {
		t.Fatalf("ffmpeg fixture: %v", err)
	}
	r := u.Upload("/v1/media", map[string]string{"purpose": "message"}, "f.mp4", src).Expect(http.StatusCreated).Map()
	body, _ := storedBytes(t, u, r["id"].(string))
	mustNotContain(t, "ffmpeg mp4", body, "SECRET-VIDEO-COMMENT", "+37.5665")
	if len(body) != len(src) {
		t.Fatal("ffmpeg mp4 layout changed")
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Variants: bounded shapes, render budget, decode capacity, erasure races
// ---------------------------------------------------------------------------------------------------------------

func noRedirect() *http.Client {
	return &http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func anonGet(t *testing.T, env *testkit.Env, path string) (int, string) {
	resp, err := noRedirect().Get(env.URL + path)
	if err != nil {
		t.Error(err)
		return 0, ""
	}
	resp.Body.Close()
	return resp.StatusCode, resp.Header.Get("Location")
}

func objectsUnder(t *testing.T, env *testkit.Env, prefix string) []storage.ObjectInfo {
	t.Helper()
	var out []storage.ObjectInfo
	if err := env.Deps.Storage.Walk(context.Background(), prefix, func(o storage.ObjectInfo) error {
		out = append(out, o)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func storageKey(t *testing.T, env *testkit.Env, id string) string {
	t.Helper()
	var key string
	if err := env.Deps.DB.Pool.QueryRow(context.Background(), `SELECT storage_key FROM assets WHERE id = $1`, id).Scan(&key); err != nil {
		t.Fatal(err)
	}
	return key
}

// Anonymous callers could create one stored variant per (width bucket × 151 ratios × fit × format): 30 requests
// stored 30 variants (219 MB in the reviewer's run).
func TestVariantShapesAreBounded(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	id := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg",
		encJPEG(halves(1600, 1600, color.RGBA{R: 255, A: 255}, color.RGBA{B: 255, A: 255}))).Expect(http.StatusCreated).Str("id")
	key := storageKey(t, env, id)
	n := 0
	for k := 10; k < 160; k += 2 {
		for _, q := range []string{
			fmt.Sprintf("w=320&h=%d&format=png", 320*k/40),
			fmt.Sprintf("w=480&h=%d&fit=contain", 480*k/40),
		} {
			if st, _ := anonGet(t, env, "/v1/media/"+id+"/content?"+q); st != http.StatusFound {
				t.Fatalf("%s: %d", q, st)
			}
			n++
		}
	}
	objs := objectsUnder(t, env, key+".v/")
	if len(objs) > 40 {
		t.Errorf("%d anonymous requests stored %d variants of one asset", n, len(objs))
	}
	for _, o := range objs {
		if strings.HasSuffix(o.Key, ".png") {
			t.Errorf("a PNG variant of an opaque JPEG was stored: %s (%d bytes)", o.Key, o.Size)
		}
	}
	// The shapes the renderers and the share module ask for still render exactly.
	for _, c := range []struct {
		q    string
		w, h int
	}{{"w=320", 320, 320}, {"w=1200&h=630&fit=cover", 1200, 630}, {"w=160&h=160&fit=cover", 160, 160}} {
		_, loc := anonGet(t, env, "/v1/media/"+id+"/content?"+c.q)
		body, hdr := fetchResp(t, loc)
		cfg, _, err := image.DecodeConfig(bytes.NewReader(body))
		if err != nil || cfg.Width != c.w || cfg.Height != c.h || hdr.Get("Content-Type") != "image/jpeg" {
			t.Errorf("%s: %v %dx%d %s", c.q, err, cfg.Width, cfg.Height, hdr.Get("Content-Type"))
		}
	}
}

// Cache-miss renders are budgeted per caller: past the budget the original is delivered instead of rendering.
func TestVariantRenderBudget(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.RateLimitScale = 1 }})
	owner := env.NewUser()
	var ids []string
	for i := 0; i < 7; i++ {
		ids = append(ids, owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg",
			encJPEG(solid(2048, 16, color.RGBA{R: uint8(30 * i), G: 90, B: 200, A: 255}))).Expect(http.StatusCreated).Str("id"))
	}
	rendered, originals := 0, 0
	start := time.Now()
	for _, id := range ids {
		orig := ""
		if _, l := anonGet(t, env, "/v1/media/"+id+"/content"); l != "" {
			orig = locationKey(t, l)
		}
		for _, w := range []int{160, 240, 320, 480, 640, 750, 828, 1080, 1200, 1280, 1536} {
			_, l := anonGet(t, env, fmt.Sprintf("/v1/media/%s/content?w=%d", id, w))
			if locationKey(t, l) == orig {
				originals++
			} else {
				rendered++
			}
		}
	}
	// The anonymous budget is 60 renders per minute (GCRA: a burst of 60, then one per second).
	if budget := 60 + int(time.Since(start).Seconds()) + 1; rendered > budget || originals == 0 {
		t.Errorf("one anonymous caller triggered %d renders (budget %d, %d originals)", rendered, budget, originals)
	}
}

// Uploads shared the two decode slots with variant renders: anonymous renders made a 64×64 upload wait (7.9 ms →
// 3.5 s in the reviewer's run). Uploads now have their own capacity.
func TestUploadsDoNotWaitForVariantRenders(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	id := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg", encJPEG(solid(1600, 1200, color.RGBA{G: 200, A: 255}))).
		Expect(http.StatusCreated).Str("id")
	entered := make(chan string, 8)
	release := make(chan struct{})
	restore := media.SetVariantRenderedHook(func(k string) {
		entered <- k
		<-release
	})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer func() { unblock(); restore() }()
	var wg sync.WaitGroup
	for _, w := range []int{320, 480, 640} {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			anonGet(t, env, fmt.Sprintf("/v1/media/%s/content?w=%d", id, w))
		}(w)
	}
	for i := 0; i < 2; i++ { // both variant slots are held
		select {
		case <-entered:
		case <-time.After(testkit.Scaled(20 * time.Second)):
			t.Fatal("renders did not start")
		}
	}
	done := make(chan int, 1)
	go func() {
		done <- owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "s.png", encPNG(solid(64, 64, color.RGBA{B: 9, A: 255}))).Status
	}()
	select {
	case st := <-done:
		if st != http.StatusCreated {
			t.Errorf("upload status %d", st)
		}
	case <-time.After(testkit.Scaled(5 * time.Second)):
		t.Error("an upload waited for variant renders")
		unblock()
		<-done
	}
	unblock()
	wg.Wait()
}

// A render in flight while the owner was erased (or the asset GC ran) stored the variant afterwards; nothing ever
// removed it.
func TestVariantRenderRacesEraseAndGC(t *testing.T) {
	env := testkit.Start(t)
	w, err := kernel.MustLookup[media.Writer](env.Deps.Registry)
	if err != nil {
		t.Fatal(err)
	}
	race := func(t *testing.T, id string, during func()) {
		entered := make(chan string, 1)
		release := make(chan struct{})
		restore := media.SetVariantRenderedHook(func(k string) {
			select {
			case entered <- k:
				<-release
			default:
			}
		})
		defer restore()
		status := make(chan int, 1)
		go func() {
			st, _ := anonGet(t, env, "/v1/media/"+id+"/content?w=320")
			status <- st
		}()
		select {
		case <-entered:
		case <-time.After(testkit.Scaled(20 * time.Second)):
			close(release)
			t.Fatal("render did not start")
		}
		during()
		close(release)
		<-status
	}

	t.Run("erase", func(t *testing.T) {
		owner := env.NewUser()
		id := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg", encJPEG(solid(1200, 800, color.RGBA{R: 90, A: 255}))).
			Expect(http.StatusCreated).Str("id")
		race(t, id, func() {
			if err := w.DeleteAllOwnedBy(context.Background(), owner.ID); err != nil {
				t.Fatal(err)
			}
			if n := len(objectsUnder(t, env, "public/"+owner.ID+"/")); n != 0 {
				t.Fatalf("%d objects right after the erase", n)
			}
		})
		if objs := objectsUnder(t, env, "public/"+owner.ID+"/"); len(objs) != 0 {
			t.Errorf("objects of the erased owner written back: %v", objs)
		}
	})
	t.Run("gc", func(t *testing.T) {
		owner := env.NewUser()
		id := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg", encJPEG(solid(1200, 800, color.RGBA{G: 90, A: 255}))).
			Expect(http.StatusCreated).Str("id")
		key := storageKey(t, env, id)
		race(t, id, func() {
			env.Exec(`UPDATE assets SET deleted_at = now() - interval '8 days' WHERE id = $1`, id)
			if err := media.RunAssetGC(context.Background(), w); err != nil {
				t.Fatal(err)
			}
		})
		if objs := objectsUnder(t, env, key); len(objs) != 0 {
			t.Errorf("objects of a collected asset written back: %v", objs)
		}
	})
}
