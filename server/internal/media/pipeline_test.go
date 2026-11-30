package media_test

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/color/palette"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"golang.org/x/image/webp"

	"webster/server/internal/media"
	"webster/server/internal/testkit"
)

// ---------------------------------------------------------------------------------------------------------------
// Fixtures (generated here; no binary files in the repository)
// ---------------------------------------------------------------------------------------------------------------

// halves is a w×h image whose left half is left and right half is right.
func halves(w, h int, left, right color.Color) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if x < w/2 {
				img.Set(x, y, left)
			} else {
				img.Set(x, y, right)
			}
		}
	}
	return img
}

func solid(w, h int, c color.Color) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < len(img.Pix); i += 4 {
		r, g, b, a := c.RGBA()
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = uint8(r>>8), uint8(g>>8), uint8(b>>8), uint8(a>>8)
	}
	return img
}

func encJPEG(img image.Image) []byte {
	var b bytes.Buffer
	_ = jpeg.Encode(&b, img, &jpeg.Options{Quality: 95})
	return b.Bytes()
}

func encPNG(img image.Image) []byte {
	var b bytes.Buffer
	_ = png.Encode(&b, img)
	return b.Bytes()
}

// exifTIFF builds a big-endian TIFF/EXIF block: IFD0 with Make, Model, Orientation and a GPS IFD pointer; the GPS IFD
// has GPSLatitudeRef N and GPSLatitude 37/1 33/1 59/1 (a real GPS EXIF structure as cameras write it).
func exifTIFF(orientation uint16) []byte {
	be := binary.BigEndian
	var t bytes.Buffer
	t.WriteString("MM")
	_ = binary.Write(&t, be, uint16(42))
	_ = binary.Write(&t, be, uint32(8))
	make_, model := "SECRETCAM\x00", "PHONE-9000\x00"
	// IFD0: 4 entries.
	const n0 = 4
	ifd0End := 8 + 2 + 12*n0 + 4
	makeOff := ifd0End
	modelOff := makeOff + len(make_)
	gpsOff := modelOff + len(model)
	entry := func(tag, typ uint16, count, value uint32) {
		_ = binary.Write(&t, be, tag)
		_ = binary.Write(&t, be, typ)
		_ = binary.Write(&t, be, count)
		_ = binary.Write(&t, be, value)
	}
	_ = binary.Write(&t, be, uint16(n0))
	entry(0x010F, 2, uint32(len(make_)), uint32(makeOff))
	entry(0x0110, 2, uint32(len(model)), uint32(modelOff))
	entry(0x0112, 3, 1, uint32(orientation)<<16) // SHORT, left-justified
	entry(0x8825, 4, 1, uint32(gpsOff))
	_ = binary.Write(&t, be, uint32(0))
	t.WriteString(make_)
	t.WriteString(model)
	// GPS IFD: 2 entries + rationals.
	const n1 = 2
	ratOff := gpsOff + 2 + 12*n1 + 4
	_ = binary.Write(&t, be, uint16(n1))
	entry(0x0001, 2, 2, uint32('N')<<24)
	entry(0x0002, 5, 3, uint32(ratOff))
	_ = binary.Write(&t, be, uint32(0))
	for _, v := range []uint32{37, 1, 33, 1, 59, 1} {
		_ = binary.Write(&t, be, v)
	}
	return t.Bytes()
}

// withExif inserts an APP1 Exif segment (and an XMP APP1 and a COM segment) after SOI.
func withExif(jpg []byte, orientation uint16) []byte {
	seg := func(marker byte, payload []byte) []byte {
		n := len(payload) + 2
		return append([]byte{0xFF, marker, byte(n >> 8), byte(n)}, payload...)
	}
	out := append([]byte{}, jpg[:2]...)
	out = append(out, seg(0xE1, append([]byte("Exif\x00\x00"), exifTIFF(orientation)...))...)
	out = append(out, seg(0xE1, []byte("http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta>SECRET-XMP</x:xmpmeta>"))...)
	out = append(out, seg(0xFE, []byte("SECRET-COMMENT"))...)
	return append(out, jpg[2:]...)
}

func pngChunk(w *bytes.Buffer, typ string, data []byte) {
	_ = binary.Write(w, binary.BigEndian, uint32(len(data)))
	w.WriteString(typ)
	w.Write(data)
	c := crc32.NewIEEE()
	c.Write([]byte(typ))
	c.Write(data)
	_ = binary.Write(w, binary.BigEndian, c.Sum32())
}

// bombPNG is a valid w×h 8-bit grayscale PNG of zeros, streamed so the test never holds the pixels (a 64 MP image
// is ~60 KB on the wire).
func bombPNG(w, h int) []byte {
	var out bytes.Buffer
	out.WriteString("\x89PNG\r\n\x1a\n")
	ihdr := make([]byte, 13)
	binary.BigEndian.PutUint32(ihdr[0:], uint32(w))
	binary.BigEndian.PutUint32(ihdr[4:], uint32(h))
	ihdr[8], ihdr[9] = 8, 0 // 8-bit grayscale
	pngChunk(&out, "IHDR", ihdr)
	var z bytes.Buffer
	zw, _ := zlib.NewWriterLevel(&z, zlib.BestCompression)
	row := make([]byte, w+1)
	for y := 0; y < h; y++ {
		_, _ = zw.Write(row)
	}
	_ = zw.Close()
	pngChunk(&out, "IDAT", z.Bytes())
	pngChunk(&out, "IEND", nil)
	return out.Bytes()
}

// pngWithText adds tEXt and eXIf chunks to a PNG.
func pngWithText(p []byte) []byte {
	var out bytes.Buffer
	out.Write(p[:33]) // signature + IHDR
	pngChunk(&out, "tEXt", []byte("Comment\x00SECRET-PNG-TEXT"))
	pngChunk(&out, "eXIf", exifTIFF(1))
	out.Write(p[33:])
	return out.Bytes()
}

// gifWithMetadata encodes frames and inserts a comment extension, an XMP application extension and an ICC application
// extension after the header, plus junk after the trailer.
func gifWithMetadata(frames int) []byte {
	g := &gif.GIF{}
	for i := 0; i < frames; i++ {
		p := image.NewPaletted(image.Rect(0, 0, 24, 16), palette.Plan9)
		for k := range p.Pix {
			p.Pix[k] = uint8(40 + i*30)
		}
		g.Image = append(g.Image, p)
		g.Delay = append(g.Delay, 10)
	}
	var b bytes.Buffer
	_ = gif.EncodeAll(&b, g)
	raw := b.Bytes()
	// Header (6) + LSD (7) + global table if any.
	i := 13
	if raw[10]&0x80 != 0 {
		i += 3 << (int(raw[10]&7) + 1)
	}
	sub := func(s string) []byte {
		var o []byte
		for len(s) > 0 {
			n := min(255, len(s))
			o = append(o, byte(n))
			o = append(o, s[:n]...)
			s = s[n:]
		}
		return append(o, 0)
	}
	var ext []byte
	ext = append(ext, 0x21, 0xFE)
	ext = append(ext, sub("SECRET-GIF-COMMENT")...)
	ext = append(ext, 0x21, 0xFF, 11)
	ext = append(ext, "XMP DataXMP"...)
	ext = append(ext, sub("<x:xmpmeta>SECRET-GIF-XMP</x:xmpmeta>")...)
	ext = append(ext, 0x21, 0xFF, 11)
	ext = append(ext, "ICCRGBG1012"...)
	ext = append(ext, sub("SECRET-GIF-ICC")...)
	out := append([]byte{}, raw[:i]...)
	out = append(out, ext...)
	out = append(out, raw[i:]...)
	return append(out, []byte("SECRET-AFTER-TRAILER")...)
}

// 1×1 WebP with alpha (VP8X + ALPH + VP8), the well-known feature-detection image.
const webpAlpha = "UklGRkoAAABXRUJQVlA4WAoAAAAQAAAAAAAAAAAAQUxQSAwAAAARBxAR/Q9ERP8DAABWUDggGAAAABQBAJ0BKgEAAQAAAP4AAA3AAP7mtQAAAA=="

func webpWithMetadata(t *testing.T) []byte {
	raw, err := base64.StdEncoding.DecodeString(webpAlpha)
	if err != nil {
		t.Fatal(err)
	}
	chunk := func(id string, data []byte) []byte {
		c := []byte(id)
		c = binary.LittleEndian.AppendUint32(c, uint32(len(data)))
		c = append(c, data...)
		if len(data)%2 == 1 {
			c = append(c, 0)
		}
		return c
	}
	out := append([]byte{}, raw...)
	out[20] |= 0x20 | 0x08 | 0x04 // VP8X: ICC, EXIF, XMP present
	out = append(out[:30], append(chunk("ICCP", []byte("SECRET-ICC-PROFILE")), out[30:]...)...)
	out = append(out, chunk("EXIF", exifTIFF(1))...)
	out = append(out, chunk("XMP ", []byte("<x:xmpmeta>SECRET-WEBP-XMP</x:xmpmeta>"))...)
	binary.LittleEndian.PutUint32(out[4:8], uint32(len(out)-8))
	return append(out, []byte("SECRET-AFTER-RIFF")...)
}

// box builds an ISO BMFF box.
func box(typ string, payload ...[]byte) []byte {
	var body []byte
	for _, p := range payload {
		body = append(body, p...)
	}
	b := binary.BigEndian.AppendUint32(nil, uint32(8+len(body)))
	return append(append(b, typ...), body...)
}

func full(version byte, flags uint32) []byte {
	return []byte{version, byte(flags >> 16), byte(flags >> 8), byte(flags)}
}

func u16(v int) []byte { return binary.BigEndian.AppendUint16(nil, uint16(v)) }
func u32(v int) []byte { return binary.BigEndian.AppendUint32(nil, uint32(v)) }

// avifWithMetadata builds an AVIF container: an av01 item (payload "AV1-IMAGE-DATA", not a real AV1 stream — the
// server does not decode AVIF), an Exif item with GPS EXIF, a mime (XMP) item and a top-level uuid XMP box.
func avifWithMetadata() []byte {
	img := []byte("AV1-IMAGE-DATA-0123456789")
	exif := append([]byte{0, 0, 0, 0}, exifTIFF(1)...) // exif_tiff_header_offset + TIFF
	xmp := []byte("<x:xmpmeta>SECRET-AVIF-XMP</x:xmpmeta>")
	infe := func(id int, typ string, extra string) []byte {
		return box("infe", full(2, 0), u16(id), u16(0), []byte(typ), []byte("\x00"+extra))
	}
	build := func(off int) []byte {
		iloc := box("iloc", full(0, 0), []byte{0x44, 0x00}, u16(3),
			u16(1), u16(0), u16(1), u32(off), u32(len(img)),
			u16(2), u16(0), u16(1), u32(off+len(img)), u32(len(exif)),
			u16(3), u16(0), u16(1), u32(off+len(img)+len(exif)), u32(len(xmp)))
		iinf := box("iinf", full(0, 0), u16(3), infe(1, "av01", ""), infe(2, "Exif", ""),
			infe(3, "mime", "application/rdf+xml\x00"))
		ispe := box("ispe", full(0, 0), u32(64), u32(48))
		meta := box("meta", full(0, 0),
			box("hdlr", full(0, 0), u32(0), []byte("pict"), make([]byte, 12), []byte("\x00")),
			box("pitm", full(0, 0), u16(1)),
			iloc, iinf,
			box("iprp", box("ipco", ispe), box("ipma", full(0, 0), u32(1), u16(1), []byte{1, 0x81})))
		ftyp := box("ftyp", []byte("avif"), u32(0), []byte("avifmif1miaf"))
		uuid := box("uuid", []byte("\xbe\x7a\xcf\xcb\x97\xa9\x42\xe8\x9c\x71\x99\x94\x91\xe3\xaf\xac"), []byte("SECRET-UUID-XMP"))
		head := append(append(ftyp, uuid...), meta...)
		return head
	}
	head := build(0)
	off := len(head) + 8
	head = build(off)
	mdat := box("mdat", img, exif, xmp)
	return append(head, mdat...)
}

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------

func storedBytes(t *testing.T, u *testkit.User, id string) ([]byte, *http.Response) {
	t.Helper()
	loc := u.Get("/v1/media/" + id + "/content").Expect(http.StatusFound).Header.Get("Location")
	resp, err := http.Get(loc)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var b bytes.Buffer
	_, _ = b.ReadFrom(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: %d", loc, resp.StatusCode)
	}
	return b.Bytes(), resp
}

func mustNotContain(t *testing.T, what string, body []byte, secrets ...string) {
	t.Helper()
	for _, s := range secrets {
		if bytes.Contains(body, []byte(s)) {
			t.Errorf("%s: %q survived the upload", what, s)
		}
	}
}

// A JPEG with real GPS EXIF (and XMP, a comment) comes out without any of it, and its EXIF orientation is applied to
// the pixels (otherwise stripping EXIF turns portrait phone photos sideways).
func TestUploadJPEGStripsGPSAndAppliesOrientation(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	red, blue := color.RGBA{R: 255, A: 255}, color.RGBA{B: 255, A: 255}
	src := withExif(encJPEG(halves(80, 40, red, blue)), 6) // stored landscape, "rotate 90° CW to display"
	if !bytes.Contains(src, []byte("SECRETCAM")) {
		t.Fatal("fixture")
	}
	r := u.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "p.jpg", src).Expect(http.StatusCreated).Map()
	if r["width"].(float64) != 40 || r["height"].(float64) != 80 {
		t.Fatalf("orientation 6 must swap the dimensions: %vx%v", r["width"], r["height"])
	}
	body, _ := storedBytes(t, u, r["id"].(string))
	mustNotContain(t, "jpeg", body, "Exif", "SECRETCAM", "PHONE-9000", "SECRET-XMP", "SECRET-COMMENT", "xmpmeta")
	if jpegHasAPP1(body) {
		t.Error("stored JPEG still has an APP1 segment")
	}
	img, err := jpeg.Decode(bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != 40 || b.Dy() != 80 {
		t.Fatalf("stored %v", b)
	}
	// Rotating 90° clockwise moves the left (red) half to the top.
	if r, _, b, _ := img.At(20, 10).RGBA(); r < 0xC000 || b > 0x4000 {
		t.Errorf("top is not red: r=%x b=%x", r, b)
	}
	if r, _, b, _ := img.At(20, 70).RGBA(); b < 0xC000 || r > 0x4000 {
		t.Errorf("bottom is not blue: r=%x b=%x", r, b)
	}
}

func jpegHasAPP1(b []byte) bool {
	for i := 2; i+4 <= len(b) && b[i] == 0xFF; {
		m := b[i+1]
		if m == 0xDA {
			return false
		}
		if m == 0xE1 {
			return true
		}
		i += 2 + int(binary.BigEndian.Uint16(b[i+2:i+4]))
	}
	return false
}

func TestUploadStripsMetadataPerFormat(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()

	// PNG: tEXt / eXIf chunks are gone (re-encoded).
	p := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "a.png", pngWithText(encPNG(solid(30, 20, color.RGBA{G: 200, A: 255})))).
		Expect(http.StatusCreated).Str("id")
	body, _ := storedBytes(t, u, p)
	mustNotContain(t, "png", body, "SECRET-PNG-TEXT", "SECRETCAM", "tEXt", "eXIf")

	// GIF: comment / XMP / ICC extensions and trailing bytes are gone; frames stay intact.
	g := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "a.gif", gifWithMetadata(3)).Expect(http.StatusCreated).Map()
	body, _ = storedBytes(t, u, g["id"].(string))
	mustNotContain(t, "gif", body, "SECRET-GIF-COMMENT", "SECRET-GIF-XMP", "XMP DataXMP", "ICCRGBG1012", "SECRET-GIF-ICC", "SECRET-AFTER-TRAILER")
	all, err := gif.DecodeAll(bytes.NewReader(body))
	if err != nil || len(all.Image) != 3 || g["width"].(float64) != 24 || g["height"].(float64) != 16 {
		t.Fatalf("gif after stripping: %v frames=%d %v", err, len(all.Image), g)
	}

	// WebP: EXIF / XMP / ICCP chunks and data after the RIFF payload are gone; the image still decodes.
	wid := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "a.webp", webpWithMetadata(t)).Expect(http.StatusCreated).Str("id")
	body, _ = storedBytes(t, u, wid)
	mustNotContain(t, "webp", body, "SECRET-ICC-PROFILE", "SECRETCAM", "SECRET-WEBP-XMP", "SECRET-AFTER-RIFF", "EXIF", "ICCP")
	if _, err := webp.Decode(bytes.NewReader(body)); err != nil {
		t.Fatalf("webp after stripping: %v", err)
	}
	if body[20]&(0x20|0x08|0x04) != 0 {
		t.Errorf("VP8X metadata flags not cleared: %08b", body[20])
	}

	// AVIF (no Go codec): Exif / XMP items and uuid boxes are zeroed at container level; the image item is untouched.
	av := avifWithMetadata()
	a := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "a.avif", av).Expect(http.StatusCreated).Map()
	if a["mime"] != "image/avif" || a["width"].(float64) != 64 || a["height"].(float64) != 48 {
		t.Fatalf("avif: %v", a)
	}
	body, _ = storedBytes(t, u, a["id"].(string))
	mustNotContain(t, "avif", body, "SECRETCAM", "PHONE-9000", "SECRET-AVIF-XMP", "SECRET-UUID-XMP")
	if !bytes.Contains(body, []byte("AV1-IMAGE-DATA-0123456789")) || len(body) != len(av) {
		t.Fatal("avif image data or layout changed")
	}
	// An AVIF whose metadata cannot be located safely is rejected rather than stored with it.
	broken := append([]byte{}, av...)
	i := bytes.Index(broken, []byte("iloc"))
	broken[i+4] = 9 // unknown iloc version
	u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "b.avif", broken).
		ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")
}

// Decompression bombs are refused on the header, before the pixels are decoded.
func TestUploadPixelLimit(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	bomb := bombPNG(8000, 8000) // 64 MP of zeros, ~60 KB compressed
	if len(bomb) > 1<<20 {
		t.Fatalf("fixture is %d bytes", len(bomb))
	}
	u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "bomb.png", bomb).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "wide.png", bombPNG(30000, 2)).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	// A large but allowed image is stored at most 4096 px on its long side.
	r := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "long.png", bombPNG(5000, 40)).Expect(http.StatusCreated).Map()
	if r["width"].(float64) != 4096 || r["height"].(float64) != 33 {
		t.Fatalf("capped size %vx%v", r["width"], r["height"])
	}
}

// decodeDC returns the average colour encoded in a BlurHash (characters 2..5).
func decodeDC(t *testing.T, h string) (int, int, int) {
	const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~"
	v := 0
	for _, c := range h[2:6] {
		v = v*83 + strings.IndexRune(chars, c)
	}
	return v >> 16, (v >> 8) & 255, v & 255
}

func TestUploadPlaceholder(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	r := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg", encJPEG(solid(120, 80, color.RGBA{R: 200, G: 60, B: 30, A: 255}))).
		Expect(http.StatusCreated).Map()
	ph, _ := r["placeholder"].(string)
	if len(ph) != 6+2*(4*3-1) || ph[0] != 'L' { // 4×3 components: size flag (4-1)+(3-1)*9 = 21 = 'L'
		t.Fatalf("placeholder %q", ph)
	}
	if cr, cg, cb := decodeDC(t, ph); abs(cr-200) > 6 || abs(cg-60) > 6 || abs(cb-30) > 6 {
		t.Fatalf("placeholder average %d,%d,%d", cr, cg, cb)
	}
	// Portrait images use 3×4 components; GIF and WebP get one too.
	p := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "p.png", encPNG(solid(20, 60, color.RGBA{B: 255, A: 255}))).
		Expect(http.StatusCreated).Map()
	if ph, _ := p["placeholder"].(string); len(ph) != 28 || ph[0] != 'T' { // (3-1)+(4-1)*9 = 29 = 'T'

		t.Fatalf("portrait placeholder %q", ph)
	}
	g := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "a.gif", gifWithMetadata(1)).Expect(http.StatusCreated).Map()
	if g["placeholder"] == nil {
		t.Fatal("gif has no placeholder")
	}
	// The placeholder is part of AssetRef (getAsset) for other viewers too.
	got := env.NewUser().Get("/v1/media/" + r["id"].(string)).Expect(http.StatusOK).Map()
	if got["placeholder"] != ph {
		t.Fatalf("getAsset placeholder %v", got["placeholder"])
	}
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func locationKey(t *testing.T, loc string) string {
	t.Helper()
	pu, err := url.Parse(loc)
	if err != nil {
		t.Fatal(err)
	}
	return pu.Path
}

func fetchResp(t *testing.T, loc string) ([]byte, http.Header) {
	t.Helper()
	resp, err := http.Get(loc)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var b bytes.Buffer
	_, _ = b.ReadFrom(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: %d %s", loc, resp.StatusCode, b.String())
	}
	return b.Bytes(), resp.Header
}

func TestVariants(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	other := env.NewUser()
	src := encJPEG(halves(1200, 800, color.RGBA{R: 255, A: 255}, color.RGBA{B: 255, A: 255}))
	pub := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg", src).Expect(http.StatusCreated).Str("id")

	get := func(u *testkit.User, q string) (string, string) {
		resp := u.Get("/v1/media/" + pub + "/content?" + q).Expect(http.StatusFound)
		return resp.Header.Get("Location"), resp.Header.Get("Cache-Control")
	}
	orig, _ := get(owner, "")
	loc, cc := get(other, "w=320")
	if cc != fmt.Sprintf("public, max-age=%d", int(media.PublicRedirectMaxAge.Seconds())) { // ADR-0822
		t.Errorf("public redirect Cache-Control %q", cc)
	}
	if locationKey(t, loc) == locationKey(t, orig) {
		t.Fatal("w=320 served the original")
	}
	body, hdr := fetchResp(t, loc)
	img, err := jpeg.Decode(bytes.NewReader(body))
	if err != nil {
		t.Fatalf("variant is not a JPEG: %v (%s)", err, hdr.Get("Content-Type"))
	}
	if b := img.Bounds(); b.Dx() != 320 || b.Dy() != 213 {
		t.Fatalf("w=320 variant is %v", b)
	}
	if ct := hdr.Get("Content-Type"); ct != "image/jpeg" {
		t.Errorf("variant Content-Type %q", ct)
	}
	if cc := hdr.Get("Cache-Control"); cc != fmt.Sprintf("public, max-age=%d", int(media.PublicRedirectMaxAge.Seconds())) {
		t.Errorf("public object Cache-Control %q", cc)
	}
	// Normalisation: 300 px rounds up to the 320 bucket; dpr multiplies; the same stored variant is reused.
	if l, _ := get(owner, "w=300"); locationKey(t, l) != locationKey(t, loc) {
		t.Errorf("w=300 → %s, want the 320 variant %s", locationKey(t, l), locationKey(t, loc))
	}
	if l, _ := get(owner, "w=160&dpr=2"); locationKey(t, l) != locationKey(t, loc) {
		t.Errorf("w=160&dpr=2 → %s, want the 320 variant", locationKey(t, l))
	}
	key := strings.TrimPrefix(locationKey(t, loc), "/"+env.Deps.Storage.Bucket()+"/")
	if ok, err := env.Deps.Storage.Exists(context.Background(), key); err != nil || !ok || !strings.Contains(key, pub+".v/") {
		t.Fatalf("variant %s not stored next to the original: %v %v", key, ok, err)
	}
	// Cover crop with both dimensions; contain fits inside; never upscaled.
	l, _ := get(owner, "w=160&h=160&fit=cover")
	body, _ = fetchResp(t, l)
	if img, _ := jpeg.Decode(bytes.NewReader(body)); img == nil || img.Bounds().Dx() != 160 || img.Bounds().Dy() != 160 {
		t.Fatalf("cover 160×160: %v", img)
	}
	l, _ = get(owner, "w=160&h=160&fit=contain")
	body, _ = fetchResp(t, l)
	if img, _ := jpeg.Decode(bytes.NewReader(body)); img == nil || img.Bounds().Dx() != 160 || img.Bounds().Dy() != 107 {
		t.Fatalf("contain 160×160: %v", img)
	}
	// The Open Graph cover URL (share/og.go: w=1200&h=630&fit=cover) yields exactly the declared og:image size.
	big := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "big.jpg", encJPEG(solid(1600, 1200, color.RGBA{B: 200, A: 255}))).
		Expect(http.StatusCreated).Str("id")
	l = owner.Get("/v1/media/" + big + "/content?w=1200&h=630&fit=cover").Expect(http.StatusFound).Header.Get("Location")
	body, _ = fetchResp(t, l)
	if img, _ := jpeg.Decode(bytes.NewReader(body)); img == nil || img.Bounds().Dx() != 1200 || img.Bounds().Dy() != 630 {
		t.Fatalf("og cover 1200×630: %v", img.Bounds())
	}
	if l, _ := get(owner, "w=4096"); locationKey(t, l) != locationKey(t, orig) {
		t.Error("w=4096 of a 1200 px image must deliver the original (no upscaling)")
	}
	// Explicit format. A PNG is never rendered from an opaque JPEG (several times larger, no better; ADR-0848): the
	// first pass asserted image/png here, which let anonymous callers store 26 MB PNGs of photos.
	l, _ = get(owner, "w=240&format=png")
	body, hdr = fetchResp(t, l)
	if _, err := jpeg.Decode(bytes.NewReader(body)); err != nil || hdr.Get("Content-Type") != "image/jpeg" {
		t.Fatalf("format=png of a JPEG: %v %s", err, hdr.Get("Content-Type"))
	}
	pngSrc := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "p.png", encPNG(solid(600, 400, color.RGBA{G: 255, A: 255}))).
		Expect(http.StatusCreated).Str("id")
	l = owner.Get("/v1/media/" + pngSrc + "/content?w=240&format=jpeg").Expect(http.StatusFound).Header.Get("Location")
	body, hdr = fetchResp(t, l)
	if _, err := jpeg.Decode(bytes.NewReader(body)); err != nil || hdr.Get("Content-Type") != "image/jpeg" {
		t.Fatalf("format=jpeg of a PNG: %v %s", err, hdr.Get("Content-Type"))
	}

	// Private assets: variants go through the same access check and are never publicly cacheable.
	priv := owner.Upload("/v1/media", map[string]string{"purpose": "message"}, "m.png", encPNG(solid(600, 400, color.RGBA{G: 255, A: 255}))).
		Expect(http.StatusCreated).Str("id")
	other.Get("/v1/media/"+priv+"/content?w=320").ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/media/"+priv+"/content?w=320").ExpectError(http.StatusNotFound, "not_found")
	resp := owner.Get("/v1/media/" + priv + "/content?w=320").Expect(http.StatusFound)
	if cc := resp.Header.Get("Cache-Control"); cc != "private, no-store" {
		t.Errorf("private redirect Cache-Control %q", cc)
	}
	body, hdr = fetchResp(t, resp.Header.Get("Location"))
	if img, err := png.Decode(bytes.NewReader(body)); err != nil || img.Bounds().Dx() != 320 {
		t.Fatalf("private variant: %v", err)
	}
	if cc := hdr.Get("Cache-Control"); cc != "private, max-age=600" {
		t.Errorf("private object Cache-Control %q", cc)
	}
	// redirect=false returns the variant's signed URL.
	su := owner.Get("/v1/media/" + priv + "/content?w=320&redirect=false").Expect(http.StatusOK).Map()
	if locationKey(t, su["url"].(string)) != locationKey(t, resp.Header.Get("Location")) {
		t.Error("redirect=false URL differs from the redirect")
	}

	// Animated GIFs are delivered as the original (a static first frame would break them).
	anim := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "a.gif", gifWithMetadata(3)).Expect(http.StatusCreated).Str("id")
	o := owner.Get("/v1/media/" + anim + "/content").Expect(http.StatusFound).Header.Get("Location")
	for i := 0; i < 2; i++ {
		v := owner.Get("/v1/media/" + anim + "/content?w=16").Expect(http.StatusFound).Header.Get("Location")
		if locationKey(t, v) != locationKey(t, o) {
			t.Fatal("animated gif variant")
		}
	}
	// A still GIF is resized (to PNG).
	var gb bytes.Buffer
	_ = gif.Encode(&gb, halves(400, 300, color.RGBA{R: 255, A: 255}, color.RGBA{G: 255, A: 255}), nil)
	still := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "s.gif", gb.Bytes()).Expect(http.StatusCreated).Str("id")
	v := owner.Get("/v1/media/" + still + "/content?w=160").Expect(http.StatusFound).Header.Get("Location")
	body, hdr = fetchResp(t, v)
	if img, err := png.Decode(bytes.NewReader(body)); err != nil || img.Bounds().Dx() != 160 || hdr.Get("Content-Type") != "image/png" {
		t.Fatalf("still gif variant: %v", err)
	}
}
