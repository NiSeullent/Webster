package share

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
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
// title, the owner line and the WEBSTER wordmark. Rendered with the Go fonts (BSD licence, embedded in
// golang.org/x/image); text whose glyphs the fonts lack (e.g. Hangul) is left out rather than drawn as tofu, and
// the card then shows the wordmark and the ASCII owner handle only (ADR-0725 §3).

type cardImage struct {
	png    []byte
	public bool
}

var (
	fontOnce             sync.Once
	titleFace, smallFace font.Face
	brandFace            font.Face
	fontErr              error
)

func loadFaces() {
	bold, err := opentype.Parse(gobold.TTF)
	if err != nil {
		fontErr = err
		return
	}
	reg, err := opentype.Parse(goregular.TTF)
	if err != nil {
		fontErr = err
		return
	}
	if titleFace, err = opentype.NewFace(bold, &opentype.FaceOptions{Size: 72, DPI: 72, Hinting: font.HintingFull}); err != nil {
		fontErr = err
		return
	}
	if smallFace, err = opentype.NewFace(reg, &opentype.FaceOptions{Size: 36, DPI: 72, Hinting: font.HintingFull}); err != nil {
		fontErr = err
		return
	}
	brandFace, fontErr = opentype.NewFace(bold, &opentype.FaceOptions{Size: 34, DPI: 72, Hinting: font.HintingFull})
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

// drawable keeps only the runes the face can draw; ok=false when some were dropped.
func drawable(face font.Face, s string) (string, bool) {
	var b strings.Builder
	ok := true
	for _, r := range s {
		if _, has := face.GlyphAdvance(r); has || r == ' ' {
			b.WriteRune(r)
		} else {
			ok = false
		}
	}
	return b.String(), ok
}

// wrap breaks s into at most maxLines lines of at most width pixels (ellipsis on overflow).
func wrap(face font.Face, s string, width fixed.Int26_6, maxLines int) []string {
	words := strings.Fields(s)
	var lines []string
	cur := ""
	for _, w := range words {
		next := w
		if cur != "" {
			next = cur + " " + w
		}
		if font.MeasureString(face, next) <= width {
			cur = next
			continue
		}
		if cur != "" {
			lines = append(lines, cur)
		}
		cur = w
		for font.MeasureString(face, cur) > width && len([]rune(cur)) > 1 {
			rs := []rune(cur)
			cut := len(rs) - 1
			for cut > 1 && font.MeasureString(face, string(rs[:cut])) > width {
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
		for len(last) > 1 && font.MeasureString(face, string(last)+"…") > width {
			last = last[:len(last)-1]
		}
		lines[maxLines-1] = string(last) + "…"
	}
	return lines
}

func renderCard(in cardInput) ([]byte, error) {
	fontOnce.Do(loadFaces)
	if fontErr != nil {
		return nil, fontErr
	}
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

	title, ok := drawable(titleFace, in.Title)
	sub, okSub := drawable(smallFace, in.Subtitle)
	if !ok {
		title = "" // never draw tofu boxes; the subtitle (ASCII handle) still identifies the site
	}
	if !okSub {
		// Keep the "@handle" part (handles are ASCII).
		if i := strings.LastIndex(in.Subtitle, "@"); i >= 0 {
			sub = in.Subtitle[i:]
		} else {
			sub = ""
		}
	}
	y := fixed.I(220)
	d.Face = titleFace
	for _, line := range wrap(titleFace, title, width, 3) {
		d.Dot = fixed.Point26_6{X: margin, Y: y}
		d.DrawString(line)
		y += fixed.I(86)
	}
	if sub != "" {
		d.Face = smallFace
		d.Src = image.NewUniform(mixC(fg, bg, 0.25))
		d.Dot = fixed.Point26_6{X: margin, Y: y + fixed.I(20)}
		for _, line := range wrap(smallFace, sub, width, 1) {
			d.DrawString(line)
		}
	}
	d.Face = brandFace
	d.Src = src
	d.Dot = fixed.Point26_6{X: margin, Y: fixed.I(cardH - 44)}
	d.DrawString("WEBSTER")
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
