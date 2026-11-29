package share

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"rsc.io/qr"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
)

// QRSVG renders text as a QR code (ECC level M) in a self-contained SVG: one <path> of unit squares, no external
// references, no scripts. size is the rendered width/height in px; margin is the quiet zone in modules.
func QRSVG(text string, size, margin int) (string, error) {
	code, err := qr.Encode(text, qr.M)
	if err != nil {
		return "", err
	}
	n := code.Size + 2*margin
	var p strings.Builder
	for y := 0; y < code.Size; y++ {
		for x := 0; x < code.Size; {
			if !code.Black(x, y) {
				x++
				continue
			}
			run := 1
			for x+run < code.Size && code.Black(x+run, y) {
				run++
			}
			fmt.Fprintf(&p, "M%d %dh%dv1h-%dz", x+margin, y+margin, run, run)
			x += run
		}
	}
	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="%d" height="%d" fill="#ffffff"/><path fill="#000000" d="%s"/></svg>`,
		size, size, n, n, n, n, p.String()), nil
}

// getShareQr encodes the short URL (code) or the canonical URL (target_type + target_id). A target QR applies the
// target's own view rule, exactly like createShareLink: the canonical URL of a page carries its site id and slug,
// and a different answer for existing-but-invisible ids would be an existence oracle. Invisible targets answer like
// unknown ones (400; the operation declares no 404). Only QR codes an anonymous viewer could get are publicly
// cacheable (ADR-0821 §3).
func (m *Module) getShareQr(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	code, tt, tid := q.Get("code"), q.Get("target_type"), q.Get("target_id")
	size, margin := 256, 2
	if s := q.Get("size"); s != "" {
		size, _ = strconv.Atoi(s)
	}
	if s := q.Get("margin"); s != "" {
		margin, _ = strconv.Atoi(s)
	}
	var text string
	shared := true
	switch {
	case code != "" && tt == "" && tid == "":
		l, err := m.linkByCode(ctx, code)
		if err != nil || !l.usable(m.d.Clock.Now()) {
			httpx.WriteError(w, r, httpx.ErrInvalidField("query.code", "unknown", "Unknown or disabled share code."))
			return
		}
		text = m.origin() + "/c/" + l.Code
	case code == "" && tt != "" && tid != "":
		if _, err := m.Canonical(ctx, tt, tid); err != nil && !httpx.IsCode(err, "not_found") {
			httpx.WriteError(w, r, err) // unknown target type
			return
		}
		ti, err := m.resolveTarget(ctx, httpx.ViewerFrom(r), tt, tid)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if !ti.Visible {
			httpx.WriteError(w, r, httpx.ErrInvalidField("query.target_id", "unknown", "Unknown target."))
			return
		}
		text = ti.Canonical
		if !httpx.ViewerFrom(r).Anonymous() {
			anon, err := m.resolveTarget(ctx, types.Viewer{}, tt, tid)
			shared = err == nil && anon.Visible
		}
	default:
		httpx.WriteError(w, r, httpx.ErrInvalidField("query", "oneOf", "Give exactly one of code or (target_type, target_id)."))
		return
	}
	svg, err := QRSVG(text, size, margin)
	if err != nil {
		httpx.WriteError(w, r, httpx.ErrInvalidField("query", "length", "Text too long for a QR code."))
		return
	}
	h := w.Header()
	h.Set("Content-Type", "image/svg+xml")
	if shared {
		h.Set("Cache-Control", "public, max-age=86400")
	} else {
		h.Set("Cache-Control", "private, max-age=86400")
		h.Set("Vary", "Cookie, Authorization")
	}
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(svg))
}
