package share

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gobold"
	"golang.org/x/image/font/gofont/goregular"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"

	"webster/server/internal/platform/httpx"
)

// Generated Open Graph card (1200×630 PNG): a theme-coloured background with a soft diagonal gradient, the site
// title, the owner line and the WEBSTER wordmark (ADR-0725 §3, ADR-0845). Text is drawn per rune with a fallback
// chain: the Go fonts (BSD licence, golang.org/x/image) for Latin, then Noto Sans KR Bold (OFL 1.1, a subset embedded
// from fonts/) for Hangul, kana and CJK punctuation. Runes no face covers (CJK ideographs, emoji) are left out
// rather than drawn as tofu; the rest of the title is kept.

type cardImage struct {
	png    []byte
	public bool
}

//go:embed fonts/NotoSansKR-Bold-subset.ttf.gz
var notoSansKRGz []byte

var (
	fontOnce              sync.Once
	goBoldFont, goRegFont *opentype.Font
	krFont                *opentype.Font
	fontErr               error
)

// loadFonts parses the fonts once. *opentype.Font is safe for concurrent use; font.Face values are not, so each
// render creates its own faces (faces()).
func loadFonts() {
	if goBoldFont, fontErr = opentype.Parse(gobold.TTF); fontErr != nil {
		return
	}
	if goRegFont, fontErr = opentype.Parse(goregular.TTF); fontErr != nil {
		return
	}
	zr, err := gzip.NewReader(bytes.NewReader(notoSansKRGz))
	if err != nil {
		fontErr = err
		return
	}
	raw, err := io.ReadAll(zr)
	if err != nil {
		fontErr = err
		return
	}
	krFont, fontErr = opentype.Parse(raw)
}

// faceChain draws each rune with the first face that has a glyph for it.
type faceChain []font.Face

func newChain(size float64, primary *opentype.Font) (faceChain, error) {
	var out faceChain
	for _, f := range []*opentype.Font{primary, krFont} {
		face, err := opentype.NewFace(f, &opentype.FaceOptions{Size: size, DPI: 72, Hinting: font.HintingFull})
		if err != nil {
			return nil, err
		}
		out = append(out, face)
	}
	return out, nil
}

func (c faceChain) faceFor(r rune) (font.Face, fixed.Int26_6, bool) {
	for _, f := range c {
		if adv, ok := f.GlyphAdvance(r); ok {
			return f, adv, true
		}
	}
	return nil, 0, false
}

// drawable keeps the runes some face can draw (collapsing the spaces left by dropped runes); ok=false when some were
// dropped.
func (c faceChain) drawable(s string) (string, bool) {
	var b strings.Builder
	ok := true
	for _, r := range s {
		if r == ' ' || r == '\u00a0' || r == '\t' || r == '\n' {
			b.WriteRune(' ')
			continue
		}
		if _, _, has := c.faceFor(r); has {
			b.WriteRune(r)
		} else {
			ok = false
		}
	}
	return strings.Join(strings.Fields(b.String()), " "), ok
}

func (c faceChain) measure(s string) fixed.Int26_6 {
	var w fixed.Int26_6
	for _, r := range s {
		if _, adv, ok := c.faceFor(r); ok {
			w += adv
		}
	}
	return w
}

func (c faceChain) draw(d *font.Drawer, s string) {
	for _, r := range s {
		f, _, ok := c.faceFor(r)
		if !ok {
			continue
		}
		d.Face = f
		d.DrawString(string(r))
	}
}

func (c faceChain) close() {
	for _, f := range c {
		_ = f.Close()
	}
}

func parseHex(h string) color.RGBA {
	h = strings.TrimPrefix(h, "#")
	if len(h) < 6 {
		h = strings.TrimPrefix(defaultCardHex, "#")
	}
	v, err := strconv.ParseUint(h[:6], 16, 32)
	if err != nil {
		v = 0x1F1B2E
	}
	return color.RGBA{R: uint8(v >> 16), G: uint8(v >> 8), B: uint8(v), A: 255}
}

func luminance(c color.RGBA) float64 {
	return (0.2126*float64(c.R) + 0.7152*float64(c.G) + 0.0722*float64(c.B)) / 255
}

func mixC(a, b color.RGBA, t float64) color.RGBA {
	l := func(x, y uint8) uint8 { return uint8(float64(x)*(1-t) + float64(y)*t) }
	return color.RGBA{R: l(a.R, b.R), G: l(a.G, b.G), B: l(a.B, b.B), A: 255}
}

// wrap breaks s into at most maxLines lines of at most width pixels (ellipsis on overflow).
func wrap(face faceChain, s string, width fixed.Int26_6, maxLines int) []string {
	words := strings.Fields(s)
	var lines []string
	cur := ""
	for _, w := range words {
		next := w
		if cur != "" {
			next = cur + " " + w
		}
		if face.measure(next) <= width {
			cur = next
			continue
		}
		if cur != "" {
			lines = append(lines, cur)
		}
		cur = w
		for face.measure(cur) > width && len([]rune(cur)) > 1 {
			rs := []rune(cur)
			cut := len(rs) - 1
			for cut > 1 && face.measure(string(rs[:cut])) > width {
				cut--
			}
			lines = append(lines, string(rs[:cut]))
			cur = string(rs[cut:])
		}
	}
	if cur != "" {
		lines = append(lines, cur)
	}
	if len(lines) > maxLines {
		lines = lines[:maxLines]
		last := []rune(lines[maxLines-1])
		for len(last) > 1 && face.measure(string(last)+"…") > width {
			last = last[:len(last)-1]
		}
		lines[maxLines-1] = string(last) + "…"
	}
	return lines
}

func renderCard(in cardInput) ([]byte, error) {
	fontOnce.Do(loadFonts)
	if fontErr != nil {
		return nil, fontErr
	}
	titleFace, err := newChain(72, goBoldFont)
	if err != nil {
		return nil, err
	}
	defer titleFace.close()
	smallFace, err := newChain(36, goRegFont)
	if err != nil {
		return nil, err
	}
	defer smallFace.close()
	brandFace, err := newChain(34, goBoldFont)
	if err != nil {
		return nil, err
	}
	defer brandFace.close()
	bg := parseHex(in.Color)
	dark := luminance(bg) < 0.55
	fg := color.RGBA{R: 20, G: 18, B: 28, A: 255}
	if dark {
		fg = color.RGBA{R: 255, G: 255, B: 255, A: 255}
	}
	shade := mixC(bg, color.RGBA{A: 255}, 0.35)
	if !dark {
		shade = mixC(bg, color.RGBA{R: 255, G: 255, B: 255, A: 255}, 0.45)
	}
	img := image.NewRGBA(image.Rect(0, 0, cardW, cardH))
	for y := 0; y < cardH; y++ {
		for x := 0; x < cardW; x++ {
			t := (float64(x)/cardW + float64(y)/cardH) / 2
			img.SetRGBA(x, y, mixC(bg, shade, t))
		}
	}
	// Bottom band.
	band := mixC(bg, fg, 0.12)
	for y := cardH - 110; y < cardH; y++ {
		for x := 0; x < cardW; x++ {
			img.SetRGBA(x, y, band)
		}
	}
	src := image.NewUniform(fg)
	d := &font.Drawer{Dst: img, Src: src}
	margin := fixed.I(80)
	width := fixed.I(cardW - 160)

	title, _ := titleFace.drawable(in.Title)
	sub, _ := smallFace.drawable(in.Subtitle)
	y := fixed.I(220)
	for _, line := range wrap(titleFace, title, width, 3) {
		d.Dot = fixed.Point26_6{X: margin, Y: y}
		titleFace.draw(d, line)
		y += fixed.I(86)
	}
	if sub != "" {
		d.Src = image.NewUniform(mixC(fg, bg, 0.25))
		d.Dot = fixed.Point26_6{X: margin, Y: y + fixed.I(20)}
		for _, line := range wrap(smallFace, sub, width, 1) {
			smallFace.draw(d, line)
		}
	}
	d.Src = src
	d.Dot = fixed.Point26_6{X: margin, Y: fixed.I(cardH - 44)}
	brandFace.draw(d, "WEBSTER")
	var buf bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// getOpenGraphImage renders (and caches) the card for a share path, evaluated as an anonymous viewer.
func (m *Module) getOpenGraphImage(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	og, err := m.openGraphFor(r.Context(), path, 0)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	key := og.card.Color + "\x00" + og.card.Title + "\x00" + og.card.Subtitle
	ci, ok := m.cards.get(key)
	if !ok {
		data, err := renderCard(og.card)
		if err != nil {
			httpx.WriteError(w, r, httpx.ErrInternal().WithCause(err))
			return
		}
		ci = cardImage{png: data, public: !og.card.Generic}
		m.cards.put(key, ci)
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "public, max-age=300")
	w.Header().Set("Content-Length", strconv.Itoa(len(ci.png)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(ci.png)
}
