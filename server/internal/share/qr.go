package share

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"rsc.io/qr"

	"webster/server/internal/platform/httpx"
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

// getShareQr encodes the short URL (code) or the canonical URL (target_type + target_id). The canonical URL is
// derived from the id alone, so no access check is needed (the operation declares no 404).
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
	switch {
	case code != "" && tt == "" && tid == "":
		l, err := m.linkByCode(ctx, code)
		if err != nil || !l.usable(m.d.Clock.Now()) {
			httpx.WriteError(w, r, httpx.ErrInvalidField("query.code", "unknown", "Unknown or disabled share code."))
			return
		}
		text = m.origin() + "/c/" + l.Code
	case code == "" && tt != "" && tid != "":
		u, err := m.Canonical(ctx, tt, tid)
		if err != nil {
			if httpx.IsCode(err, "not_found") {
				httpx.WriteError(w, r, httpx.ErrInvalidField("query.target_id", "unknown", "Unknown target."))
				return
			}
			httpx.WriteError(w, r, err)
			return
		}
		text = u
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
	h.Set("Cache-Control", "public, max-age=86400")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(svg))
}
