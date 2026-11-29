package media

import (
	"bytes"
	"encoding/binary"
	"errors"
)

// Metadata handling (ADR-0843 §3). JPEG and PNG are decoded and re-encoded, which drops every metadata segment
// (EXIF incl. GPS, XMP, IPTC, ICC, comments, trailing data); the JPEG EXIF orientation is applied to the pixels
// first. The other types are rewritten at container level, without re-encoding:
//   - WebP: only the image chunks (VP8, VP8L, VP8X, ALPH, ANIM, ANMF) are kept; EXIF, XMP, ICCP and unknown chunks
//     and anything after the RIFF payload are dropped, and the VP8X flags are cleared accordingly. Animation frames
//     keep only their ALPH/VP8/VP8L sub-chunks (ADR-0848).
//   - APNG (an animated PNG cannot be re-encoded by image/png): chunk-level whitelist, see stripAPNG (ADR-0848).
//   - GIF: comment extensions and every application extension except the animation loop (NETSCAPE2.0 /
//     ANIMEXTS1.0) — XMP ("XMP DataXMP"), ICC ("ICCRGBG1012") and the like — and bytes after the trailer are dropped.
//   - AVIF (Go has no AVIF codec): the payload bytes of Exif items and of mime items (XMP) are zeroed in place, and
//     top-level uuid boxes (XMP per ISO/IEC 14496-12 Annex) plus udta boxes become `free` boxes with zeroed payload.
//     Offsets stay valid, so the image is unchanged. Files whose metadata cannot be located safely are rejected.
//   - MP4 / M4A video and audio: moov/udta, moov/meta, trak/udta, trak/meta and uuid boxes become free boxes the same
//     way (stripMP4Metadata, ADR-0848).

var errMetadata = errors.New("media: malformed container")

// jpegOrientation returns the EXIF orientation (1–8) of a JPEG, 1 when absent or unreadable.
func jpegOrientation(data []byte) int {
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return 1
	}
	for i := 2; i+4 <= len(data); {
		if data[i] != 0xFF {
			return 1
		}
		marker := data[i+1]
		if marker == 0xFF { // fill byte
			i++
			continue
		}
		if marker == 0xDA || marker == 0xD9 { // start of scan / end of image
			return 1
		}
		if marker >= 0xD0 && marker <= 0xD7 || marker == 0x01 {
			i += 2
			continue
		}
		size := int(binary.BigEndian.Uint16(data[i+2 : i+4]))
		if size < 2 || i+2+size > len(data) {
			return 1
		}
		seg := data[i+4 : i+2+size]
		if marker == 0xE1 && bytes.HasPrefix(seg, []byte("Exif\x00\x00")) {
			if o := tiffOrientation(seg[6:]); o != 0 {
				return o
			}
		}
		i += 2 + size
	}
	return 1
}

// tiffOrientation reads tag 0x0112 of IFD0 of a TIFF structure (0 when absent).
func tiffOrientation(t []byte) int {
	if len(t) < 8 {
		return 0
	}
	var bo binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		bo = binary.LittleEndian
	case "MM":
		bo = binary.BigEndian
	default:
		return 0
	}
	if bo.Uint16(t[2:4]) != 42 {
		return 0
	}
	off := int(bo.Uint32(t[4:8]))
	if off < 8 || off+2 > len(t) {
		return 0
	}
	n := int(bo.Uint16(t[off : off+2]))
	for k := 0; k < n; k++ {
		e := off + 2 + 12*k
		if e+12 > len(t) {
			return 0
		}
		if bo.Uint16(t[e:e+2]) == 0x0112 && bo.Uint16(t[e+2:e+4]) == 3 { // SHORT
			v := int(bo.Uint16(t[e+8 : e+10]))
			if v >= 1 && v <= 8 {
				return v
			}
			return 0
		}
	}
	return 0
}

// stripWebPMetadata keeps only the image chunks of a RIFF/WebP container (see the package comment above). Animation
// frames keep only their ALPH/VP8/VP8L sub-chunks. The caller has run webpLayout.
func stripWebPMetadata(data []byte) ([]byte, error) {
	chunks, err := riffChunks(data, 12, riffEnd(data))
	if err != nil || len(chunks) == 0 {
		return nil, errUndecodable
	}
	out := make([]byte, 0, len(data))
	out = append(out, data[:12]...)
	if id := chunks[0].id; id == "VP8 " || id == "VP8L" {
		chunks = chunks[:1] // simple format: nothing after the image is part of it
	}
	for _, c := range chunks {
		whole := data[c.off-8 : c.next]
		switch c.id {
		case "VP8X":
			x := append([]byte(nil), whole...)
			x[8] &^= 0x20 | 0x08 | 0x04 // ICC, EXIF and XMP flags
			out = append(out, x...)
		case "VP8 ", "VP8L", "ALPH", "ANIM":
			out = append(out, whole...)
		case "ANMF":
			if c.size < 16 {
				return nil, errUndecodable
			}
			frame := append([]byte(nil), data[c.off:c.off+16]...)
			sub, err := riffChunks(data, c.off+16, c.off+c.size)
			if err != nil {
				return nil, errUndecodable
			}
			for _, k := range sub {
				if k.id == "ALPH" || k.id == "VP8 " || k.id == "VP8L" {
					frame = append(frame, data[k.off-8:k.next]...)
				}
			}
			out = appendRIFFChunk(out, "ANMF", frame)
		default:
			// EXIF, XMP , ICCP and unknown chunks are dropped.
		}
	}
	binary.LittleEndian.PutUint32(out[4:8], uint32(len(out)-8))
	return out, nil
}

// stripGIFMetadata rewrites a GIF without comment and non-animation application extensions and without anything after
// the trailer.
func stripGIFMetadata(data []byte) ([]byte, error) {
	out, _, _, err := gifStructure(data)
	return out, err
}

// gifStructure walks the blocks of a GIF: the stripped file, the number of frames and the sum of their areas.
func gifStructure(data []byte) ([]byte, int, int64, error) {
	if len(data) < 13 {
		return nil, 0, 0, errMetadata
	}
	out := make([]byte, 0, len(data))
	i := 13
	if data[10]&0x80 != 0 {
		i += 3 << (int(data[10]&0x07) + 1)
	}
	if i > len(data) {
		return nil, 0, 0, errMetadata
	}
	out = append(out, data[:i]...)
	// subBlocks returns the end of the sub-block chain starting at j.
	subBlocks := func(j int) (int, error) {
		for {
			if j >= len(data) {
				return 0, errMetadata
			}
			n := int(data[j])
			j++
			if n == 0 {
				return j, nil
			}
			j += n
		}
	}
	frames := 0
	var pixels int64
	for {
		if i >= len(data) {
			return nil, 0, 0, errMetadata
		}
		switch data[i] {
		case 0x3B: // trailer
			out = append(out, 0x3B)
			return out, frames, pixels, nil
		case 0x2C: // image descriptor
			if i+10 > len(data) {
				return nil, 0, 0, errMetadata
			}
			j := i + 10
			if data[i+9]&0x80 != 0 {
				j += 3 << (int(data[i+9]&0x07) + 1)
			}
			j++ // LZW minimum code size
			end, err := subBlocks(j)
			if err != nil {
				return nil, 0, 0, err
			}
			out = append(out, data[i:end]...)
			frames++
			pixels += int64(binary.LittleEndian.Uint16(data[i+5:i+7])) * int64(binary.LittleEndian.Uint16(data[i+7:i+9]))
			i = end
		case 0x21: // extension
			if i+2 > len(data) {
				return nil, 0, 0, errMetadata
			}
			label := data[i+1]
			end, err := subBlocks(i + 2)
			if err != nil {
				return nil, 0, 0, err
			}
			keep := false
			switch label {
			case 0xF9, 0x01: // graphic control, plain text (visible content)
				keep = true
			case 0xFF: // application: first sub-block is the 8+3 byte identifier
				if i+3+11 <= len(data) && data[i+2] == 11 {
					id := string(data[i+3 : i+14])
					keep = id == "NETSCAPE2.0" || id == "ANIMEXTS1.0"
				}
			}
			if keep {
				out = append(out, data[i:end]...)
			}
			i = end
		default:
			return nil, 0, 0, errMetadata
		}
	}
}

// isoBox is one ISO BMFF box: [start, end) of the whole box, payload from body.
type isoBox struct {
	typ        string
	start, end int
	body       int
}

// isoBoxes lists the boxes in data[from:to].
func isoBoxes(data []byte, from, to int) ([]isoBox, error) {
	var out []isoBox
	for i := from; i < to; {
		if i+8 > to {
			return nil, errMetadata
		}
		size := int64(binary.BigEndian.Uint32(data[i : i+4]))
		typ := string(data[i+4 : i+8])
		body := i + 8
		switch size {
		case 0:
			size = int64(to - i)
		case 1:
			if i+16 > to {
				return nil, errMetadata
			}
			size = int64(binary.BigEndian.Uint64(data[i+8 : i+16]))
			body = i + 16
		}
		if size < int64(body-i) || int64(i)+size > int64(to) {
			return nil, errMetadata
		}
		if typ == "uuid" {
			body += 16
			if body > i+int(size) {
				return nil, errMetadata
			}
		}
		out = append(out, isoBox{typ: typ, start: i, end: i + int(size), body: body})
		i += int(size)
	}
	return out, nil
}

func zero(b []byte) {
	for i := range b {
		b[i] = 0
	}
}

// toFree turns a box into a `free` box whose payload is zero (offset-preserving removal).
func toFree(data []byte, b isoBox) {
	copy(data[b.start+4:b.start+8], "free")
	hdr := 8
	if binary.BigEndian.Uint32(data[b.start:b.start+4]) == 1 {
		hdr = 16
	}
	zero(data[b.start+hdr : b.end])
}

func readUint(b []byte, n int) (uint64, bool) {
	if len(b) < n {
		return 0, false
	}
	var v uint64
	for _, c := range b[:n] {
		v = v<<8 | uint64(c)
	}
	return v, true
}

// stripAVIFMetadata zeroes Exif/XMP payloads of an AVIF (HEIF) file in place (see the package comment).
func stripAVIFMetadata(in []byte) ([]byte, error) {
	data := append([]byte(nil), in...)
	top, err := isoBoxes(data, 0, len(data))
	if err != nil || len(top) == 0 || top[0].typ != "ftyp" {
		return nil, errMetadata
	}
	for _, b := range top {
		switch b.typ {
		case "uuid", "udta":
			toFree(data, b)
		case "moov":
			if err := stripMovie(data, b); err != nil {
				return nil, err
			}
		case "meta":
			if err := stripHEIFMeta(data, b); err != nil {
				return nil, err
			}
		}
	}
	return data, nil
}

// stripMovie turns the metadata boxes of a moov box into free boxes: moov/udta (QuickTime/3GPP user data such as
// ©xyz location, ©cmt, ©too), moov/meta (iTunes ilst, mdta keys), uuid boxes (XMP), and the same in every trak.
func stripMovie(data []byte, moov isoBox) error {
	kids, err := isoBoxes(data, moov.body, moov.end)
	if err != nil {
		return err
	}
	for _, k := range kids {
		switch k.typ {
		case "udta", "meta", "uuid":
			toFree(data, k)
		case "trak":
			tk, err := isoBoxes(data, k.body, k.end)
			if err != nil {
				return err
			}
			for _, t := range tk {
				if t.typ == "udta" || t.typ == "meta" || t.typ == "uuid" {
					toFree(data, t)
				}
			}
		}
	}
	return nil
}

// stripMP4Metadata removes the metadata of an MP4 / M4A (ISO BMFF) file (on a copy), at container level: the
// metadata boxes become zeroed free boxes, so every offset (stco/co64 into mdat) stays valid and the media data is
// untouched. Top-level udta / meta / uuid boxes go as well. A malformed box structure is an error.
func stripMP4Metadata(in []byte) ([]byte, error) {
	data := append([]byte(nil), in...)
	top, err := isoBoxes(data, 0, len(data))
	if err != nil || len(top) == 0 || top[0].typ != "ftyp" {
		return nil, errMetadata
	}
	for _, b := range top {
		switch b.typ {
		case "udta", "meta", "uuid":
			toFree(data, b)
		case "moov":
			if err := stripMovie(data, b); err != nil {
				return nil, err
			}
		}
	}
	return data, nil
}

func stripHEIFMeta(data []byte, meta isoBox) error {
	kids, err := isoBoxes(data, meta.body+4, meta.end) // FullBox: version + flags
	if err != nil {
		return err
	}
	var iinf, iloc, idat *isoBox
	for k := range kids {
		switch kids[k].typ {
		case "iinf":
			iinf = &kids[k]
		case "iloc":
			iloc = &kids[k]
		case "idat":
			idat = &kids[k]
		case "uuid":
			toFree(data, kids[k])
		}
	}
	if iinf == nil {
		return nil
	}
	// Item types.
	metaItems := map[uint32]bool{}
	p := iinf.body
	if p+4 > iinf.end {
		return errMetadata
	}
	ver := data[p]
	p += 4
	cntLen := 2
	if ver != 0 {
		cntLen = 4
	}
	if _, ok := readUint(data[p:iinf.end], cntLen); !ok {
		return errMetadata
	}
	p += cntLen
	infes, err := isoBoxes(data, p, iinf.end)
	if err != nil {
		return err
	}
	for _, e := range infes {
		if e.typ != "infe" || e.body+4 > e.end {
			continue
		}
		v := data[e.body]
		q := e.body + 4
		if v < 2 {
			continue // item_type only exists from version 2
		}
		idLen := 2
		if v >= 3 {
			idLen = 4
		}
		id, ok := readUint(data[q:e.end], idLen)
		if !ok || q+idLen+2+4 > e.end {
			return errMetadata
		}
		q += idLen + 2 // item_protection_index
		typ := string(data[q : q+4])
		q += 4
		switch typ {
		case "Exif":
			metaItems[uint32(id)] = true
		case "mime":
			// item_name\0 content_type\0 …: every mime item (XMP is application/rdf+xml) is metadata, not image data.
			metaItems[uint32(id)] = true
		}
	}
	if len(metaItems) == 0 {
		return nil
	}
	if iloc == nil {
		return errMetadata
	}
	// Item locations.
	b := data[iloc.body:iloc.end]
	if len(b) < 6 {
		return errMetadata
	}
	at := func(q int) []byte {
		if q < 0 || q > len(b) {
			return nil
		}
		return b[q:]
	}
	v := b[0]
	if v > 2 {
		return errMetadata
	}
	q := 4
	offSize, lenSize := int(b[q]>>4), int(b[q]&0x0F)
	baseSize, idxSize := int(b[q+1]>>4), int(b[q+1]&0x0F)
	q += 2
	if v != 1 && v != 2 {
		idxSize = 0
	}
	cntLen = 2
	if v == 2 {
		cntLen = 4
	}
	count, ok := readUint(at(q), cntLen)
	if !ok {
		return errMetadata
	}
	q += cntLen
	for n := uint64(0); n < count; n++ {
		idLen := 2
		if v == 2 {
			idLen = 4
		}
		id, ok := readUint(at(q), idLen)
		if !ok {
			return errMetadata
		}
		q += idLen
		method := 0
		if v == 1 || v == 2 {
			m, ok := readUint(at(q), 2)
			if !ok {
				return errMetadata
			}
			method = int(m & 0x0F)
			q += 2
		}
		q += 2 // data_reference_index
		base, ok := readUint(at(q), baseSize)
		if !ok && baseSize > 0 {
			return errMetadata
		}
		q += baseSize
		ext, ok := readUint(at(q), 2)
		if !ok {
			return errMetadata
		}
		q += 2
		for e := uint64(0); e < ext; e++ {
			q += idxSize
			off, ok1 := readUint(at(q), offSize)
			q += offSize
			ln, ok2 := readUint(at(q), lenSize)
			q += lenSize
			if (!ok1 && offSize > 0) || (!ok2 && lenSize > 0) || q > len(b) {
				return errMetadata
			}
			if !metaItems[uint32(id)] {
				continue
			}
			var from, to uint64
			switch method {
			case 0:
				from = base + off
			case 1:
				if idat == nil {
					return errMetadata
				}
				from = uint64(idat.body) + base + off
			default:
				return errMetadata // item-offset construction: cannot locate the bytes safely
			}
			if ln == 0 {
				return errMetadata // "to the end of the file": refuse rather than guess
			}
			to = from + ln
			if to > uint64(len(data)) || from > to {
				return errMetadata
			}
			zero(data[from:to])
		}
	}
	return nil
}

// avifSize returns the first `ispe` (image spatial extents) of the meta/iprp/ipco boxes.
func avifSize(data []byte) (int, int, bool) {
	top, err := isoBoxes(data, 0, len(data))
	if err != nil {
		return 0, 0, false
	}
	for _, b := range top {
		if b.typ != "meta" {
			continue
		}
		kids, err := isoBoxes(data, b.body+4, b.end)
		if err != nil {
			return 0, 0, false
		}
		for _, k := range kids {
			if k.typ != "iprp" {
				continue
			}
			props, err := isoBoxes(data, k.body, k.end)
			if err != nil {
				return 0, 0, false
			}
			for _, pc := range props {
				if pc.typ != "ipco" {
					continue
				}
				items, err := isoBoxes(data, pc.body, pc.end)
				if err != nil {
					return 0, 0, false
				}
				for _, it := range items {
					if it.typ == "ispe" && it.body+12 <= it.end {
						w := int(binary.BigEndian.Uint32(data[it.body+4 : it.body+8]))
						h := int(binary.BigEndian.Uint32(data[it.body+8 : it.body+12]))
						return w, h, w > 0 && h > 0
					}
				}
			}
		}
	}
	return 0, 0, false
}
