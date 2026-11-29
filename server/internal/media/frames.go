package media

import (
	"bytes"
	"encoding/binary"
	"image/gif"
	"image/jpeg"
)

// Frame-level inspection (ADR-0848). Before any pixel is decoded, every raster upload and every variant source is
// parsed down to its frames: the canvas and every frame must pass the bomb guard, each frame must fit its canvas (and,
// for WebP, the bitstream header must match the size its container declares), and the sum of the frame areas is
// bounded. The header-only DecodeConfig of the codecs is not enough on its own: golang.org/x/image v0.28 takes a WebP's
// size from the VP8X chunk and then decodes a VP8L bitstream of any size behind it, and gif.Decode decodes every
// frame even when it keeps only the first.

// maxAnimatedPixels bounds the sum of the frame areas of an image (decoders and viewers process every frame).
const maxAnimatedPixels = 250_000_000

// rasterLayout is the frame structure of a raster image.
type rasterLayout struct {
	w, h     int   // canvas (GIF logical screen, PNG IHDR, WebP canvas)
	animated bool  // more than one frame is shown (animated GIF, APNG, animated WebP)
	pixels   int64 // sum of the frame areas
}

// animatable reports whether the type can be animated (such sources are delivered as the original).
func animatable(mime string) bool {
	return mime == "image/gif" || mime == "image/png" || mime == "image/webp"
}

// inspectRaster parses the container of a JPEG/PNG/GIF/WebP and applies the bomb guard to the canvas and to every
// frame. errTooLarge: over the limits; errUndecodable: malformed.
func inspectRaster(mime string, data []byte) (rasterLayout, error) {
	var l rasterLayout
	var err error
	switch mime {
	case "image/jpeg":
		cfg, cerr := jpeg.DecodeConfig(bytes.NewReader(data))
		if cerr != nil {
			return l, errUndecodable
		}
		l = rasterLayout{w: cfg.Width, h: cfg.Height, pixels: int64(cfg.Width) * int64(cfg.Height)}
	case "image/png":
		l, err = pngLayout(data)
	case "image/gif":
		l, err = gifLayout(data)
	case "image/webp":
		l, err = webpLayout(data)
	default:
		return l, errUndecodable
	}
	if err != nil {
		return l, err
	}
	if !dimsAllowed(l.w, l.h) || l.pixels > maxAnimatedPixels {
		return l, errTooLarge
	}
	return l, nil
}

// ---------------------------------------------------------------------------------------------------------------
// PNG / APNG
// ---------------------------------------------------------------------------------------------------------------

const pngSignature = "\x89PNG\r\n\x1a\n"

// pngChunks calls fn for every chunk up to and including IEND (type, the whole chunk incl. length and CRC, payload).
func pngChunks(data []byte, fn func(typ string, chunk, payload []byte) error) error {
	if len(data) < 8 || string(data[:8]) != pngSignature {
		return errUndecodable
	}
	for i := 8; ; {
		if i+12 > len(data) {
			return errUndecodable // no IEND
		}
		n := int64(binary.BigEndian.Uint32(data[i : i+4]))
		if n > int64(len(data)-i-12) {
			return errUndecodable
		}
		typ := string(data[i+4 : i+8])
		end := i + 12 + int(n)
		if err := fn(typ, data[i:end], data[i+8:i+8+int(n)]); err != nil {
			return err
		}
		if typ == "IEND" {
			return nil
		}
		i = end
	}
}

func pngLayout(data []byte) (rasterLayout, error) {
	var l rasterLayout
	var frames int64
	seenIDAT := false
	err := pngChunks(data, func(typ string, _, p []byte) error {
		switch typ {
		case "IHDR":
			if len(p) < 13 || l.w != 0 {
				return errUndecodable
			}
			l.w, l.h = int(binary.BigEndian.Uint32(p[0:4])), int(binary.BigEndian.Uint32(p[4:8]))
			if !dimsAllowed(l.w, l.h) {
				return errTooLarge
			}
		case "acTL":
			if !seenIDAT { // an acTL after the image data is ignored by decoders
				l.animated = true
			}
		case "fcTL":
			if len(p) < 26 || l.w == 0 {
				return errUndecodable
			}
			fw, fh := int64(binary.BigEndian.Uint32(p[4:8])), int64(binary.BigEndian.Uint32(p[8:12]))
			fx, fy := int64(binary.BigEndian.Uint32(p[12:16])), int64(binary.BigEndian.Uint32(p[16:20]))
			if fw == 0 || fh == 0 || fx+fw > int64(l.w) || fy+fh > int64(l.h) {
				return errUndecodable
			}
			l.pixels += fw * fh
			frames++
		case "IDAT":
			seenIDAT = true
		}
		return nil
	})
	if err != nil {
		return l, err
	}
	if l.w == 0 || !seenIDAT {
		return l, errUndecodable
	}
	if !l.animated || frames == 0 {
		l.animated = false
		l.pixels = int64(l.w) * int64(l.h)
	} else if p := int64(l.w) * int64(l.h); l.pixels < p {
		l.pixels = p // a default image outside the animation is decoded as well
	}
	return l, nil
}

// apngKeep are the chunks an APNG keeps: image data, animation control and colour/size interpretation. Text (tEXt,
// zTXt, iTXt), EXIF, ICC profiles, timestamps, private chunks and anything after IEND are dropped.
var apngKeep = map[string]bool{
	"IHDR": true, "PLTE": true, "tRNS": true, "IDAT": true, "IEND": true, "acTL": true, "fcTL": true, "fdAT": true,
	"gAMA": true, "cHRM": true, "sRGB": true, "sBIT": true, "bKGD": true, "pHYs": true,
}

// stripAPNG rewrites an (animated) PNG with only the apngKeep chunks; chunks are copied verbatim (CRCs stay valid).
func stripAPNG(data []byte) ([]byte, error) {
	out := append(make([]byte, 0, len(data)), pngSignature...)
	err := pngChunks(data, func(typ string, chunk, _ []byte) error {
		if apngKeep[typ] {
			out = append(out, chunk...)
		}
		return nil
	})
	return out, err
}

// ---------------------------------------------------------------------------------------------------------------
// GIF
// ---------------------------------------------------------------------------------------------------------------

func gifLayout(data []byte) (rasterLayout, error) {
	cfg, err := gif.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return rasterLayout{}, errUndecodable
	}
	if !dimsAllowed(cfg.Width, cfg.Height) {
		return rasterLayout{}, errTooLarge
	}
	_, frames, pixels, err := gifStructure(data)
	if err != nil || frames == 0 {
		return rasterLayout{}, errUndecodable
	}
	return rasterLayout{w: cfg.Width, h: cfg.Height, animated: frames > 1, pixels: pixels}, nil
}

// ---------------------------------------------------------------------------------------------------------------
// WebP
// ---------------------------------------------------------------------------------------------------------------

func le24(b []byte) int { return int(b[0]) | int(b[1])<<8 | int(b[2])<<16 }

// riffEnd is the end of the RIFF payload (bytes after it are not part of the file).
func riffEnd(data []byte) int {
	end := 8 + int(binary.LittleEndian.Uint32(data[4:8]))
	if end > len(data) || end < 12 {
		end = len(data)
	}
	return end
}

// riffChunk is one chunk of a RIFF container: the payload is data[off:off+size], the whole chunk (with its header
// and pad byte) data[off-8:next].
type riffChunk struct {
	id              string
	off, size, next int
}

// riffChunks lists the chunks of data[from:to].
func riffChunks(data []byte, from, to int) ([]riffChunk, error) {
	var out []riffChunk
	for i := from; i < to; {
		if i+8 > to {
			return nil, errUndecodable
		}
		size := int64(binary.LittleEndian.Uint32(data[i+4 : i+8]))
		if size > int64(to-i-8) {
			return nil, errUndecodable
		}
		next := i + 8 + int(size) + int(size%2)
		if next > to {
			next = to // a missing pad byte on the last chunk
		}
		out = append(out, riffChunk{id: string(data[i : i+4]), off: i + 8, size: int(size), next: next})
		i = next
	}
	return out, nil
}

// webpBitstreamSize returns the size declared by a VP8 (lossy key frame) or VP8L (lossless) bitstream header.
func webpBitstreamSize(id string, p []byte) (int, int, error) {
	switch id {
	case "VP8 ":
		if len(p) < 10 || p[0]&1 != 0 || p[3] != 0x9d || p[4] != 0x01 || p[5] != 0x2a {
			return 0, 0, errUndecodable
		}
		w, h := int(binary.LittleEndian.Uint16(p[6:8])&0x3fff), int(binary.LittleEndian.Uint16(p[8:10])&0x3fff)
		if w == 0 || h == 0 {
			return 0, 0, errUndecodable
		}
		return w, h, nil
	case "VP8L":
		if len(p) < 5 || p[0] != 0x2f {
			return 0, 0, errUndecodable
		}
		bits := binary.LittleEndian.Uint32(p[1:5])
		if bits>>29 != 0 { // version
			return 0, 0, errUndecodable
		}
		return int(bits&0x3fff) + 1, int(bits>>14&0x3fff) + 1, nil
	}
	return 0, 0, errUndecodable
}

// webpFrame checks the frame data (ALPH? + VP8/VP8L) of a still image or of an ANMF frame, data[from:to], against
// the size its container declares (w×h), and returns the alpha and bitstream chunks.
func webpFrame(data []byte, from, to, w, h int) (alph, bits *riffChunk, err error) {
	chunks, err := riffChunks(data, from, to)
	if err != nil {
		return nil, nil, err
	}
	for k := range chunks {
		c := &chunks[k]
		switch c.id {
		case "ALPH":
			if alph == nil {
				alph = c
			}
		case "VP8 ", "VP8L":
			if bits != nil {
				return nil, nil, errUndecodable
			}
			bw, bh, err := webpBitstreamSize(c.id, data[c.off:c.off+c.size])
			if err != nil {
				return nil, nil, err
			}
			if !dimsAllowed(bw, bh) {
				return nil, nil, errTooLarge
			}
			if bw != w || bh != h {
				return nil, nil, errUndecodable // a small header in front of a large bitstream (or the reverse)
			}
			bits = c
		}
	}
	if bits == nil {
		return nil, nil, errUndecodable
	}
	return alph, bits, nil
}

// anmfHeader is the frame rectangle of an ANMF payload (at least 16 bytes).
func anmfHeader(p []byte) (x, y, w, h int) {
	return 2 * le24(p[0:3]), 2 * le24(p[3:6]), le24(p[6:9]) + 1, le24(p[9:12]) + 1
}

func webpLayout(data []byte) (rasterLayout, error) {
	var l rasterLayout
	if len(data) < 20 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
		return l, errUndecodable
	}
	end := riffEnd(data)
	chunks, err := riffChunks(data, 12, end)
	if err != nil || len(chunks) == 0 {
		return l, errUndecodable
	}
	first := chunks[0]
	if first.id == "VP8 " || first.id == "VP8L" { // simple format: the first chunk is the image
		w, h, err := webpBitstreamSize(first.id, data[first.off:first.off+first.size])
		if err != nil {
			return l, err
		}
		if !dimsAllowed(w, h) {
			return l, errTooLarge
		}
		return rasterLayout{w: w, h: h, pixels: int64(w) * int64(h)}, nil
	}
	if first.id != "VP8X" || first.size < 10 {
		return l, errUndecodable
	}
	p := data[first.off : first.off+first.size]
	flags := p[0]
	l.w, l.h = le24(p[4:7])+1, le24(p[7:10])+1
	if !dimsAllowed(l.w, l.h) {
		return l, errTooLarge
	}
	if flags&0x02 == 0 { // still: exactly one bitstream, the size of the canvas
		for _, c := range chunks[1:] {
			if c.id == "ANMF" || c.id == "VP8X" {
				return l, errUndecodable
			}
		}
		if _, _, err := webpFrame(data, first.next, end, l.w, l.h); err != nil {
			return l, err
		}
		l.pixels = int64(l.w) * int64(l.h)
		return l, nil
	}
	// Animated: ANIM, then the frames, each inside the canvas with a bitstream of the declared frame size.
	anim := false
	for _, c := range chunks[1:] {
		switch c.id {
		case "ANIM":
			anim = true
		case "VP8 ", "VP8L", "ALPH", "VP8X":
			return l, errUndecodable
		case "ANMF":
			if !anim || c.size < 16 {
				return l, errUndecodable
			}
			fx, fy, fw, fh := anmfHeader(data[c.off:])
			if fx+fw > l.w || fy+fh > l.h {
				return l, errUndecodable
			}
			if _, _, err := webpFrame(data, c.off+16, c.off+c.size, fw, fh); err != nil {
				return l, err
			}
			l.pixels += int64(fw) * int64(fh)
			l.animated = true
		}
	}
	if !l.animated {
		return l, errUndecodable
	}
	return l, nil
}

// webpFirstFrame returns the first frame of an animated WebP as a still WebP (to validate it and compute the
// placeholder; x/image cannot decode animations). The caller has run webpLayout.
func webpFirstFrame(data []byte) ([]byte, error) {
	chunks, err := riffChunks(data, 12, riffEnd(data))
	if err != nil {
		return nil, err
	}
	for _, c := range chunks {
		if c.id != "ANMF" || c.size < 16 {
			continue
		}
		_, _, fw, fh := anmfHeader(data[c.off:])
		alph, bits, err := webpFrame(data, c.off+16, c.off+c.size, fw, fh)
		if err != nil {
			return nil, err
		}
		var body []byte
		if alph != nil && bits.id == "VP8 " {
			x := append([]byte{0x10, 0, 0, 0}, u24le(fw-1)...) // VP8X with the alpha flag
			body = appendRIFFChunk(body, "VP8X", append(x, u24le(fh-1)...))
			body = append(body, data[alph.off-8:alph.next]...)
		}
		body = append(body, data[bits.off-8:bits.next]...)
		out := append([]byte("RIFF"), binary.LittleEndian.AppendUint32(nil, uint32(4+len(body)))...)
		return append(append(out, "WEBP"...), body...), nil
	}
	return nil, errUndecodable
}

func u24le(v int) []byte { return []byte{byte(v), byte(v >> 8), byte(v >> 16)} }

func appendRIFFChunk(out []byte, id string, p []byte) []byte {
	out = append(out, id...)
	out = binary.LittleEndian.AppendUint32(out, uint32(len(p)))
	out = append(out, p...)
	if len(p)%2 == 1 {
		out = append(out, 0)
	}
	return out
}
