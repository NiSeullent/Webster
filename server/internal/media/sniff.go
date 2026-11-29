package media

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"

	"golang.org/x/image/webp"
)

// Allowed upload types (OpenAPI uploadMedia): the declared Content-Type is never trusted; the type is sniffed from
// the first bytes.
type mediaType struct {
	Mime string
	Kind string // image | video | audio | font
}

// Size limits per kind (OpenAPI MediaUpload.file).
var kindLimit = map[string]int64{"image": 20 << 20, "video": 100 << 20, "audio": 100 << 20, "font": 2 << 20}

// sniff identifies the media type from the leading bytes (at least 32 are needed).
func sniff(b []byte) (mediaType, bool) {
	has := func(off int, sig string) bool {
		return len(b) >= off+len(sig) && string(b[off:off+len(sig)]) == sig
	}
	switch {
	case len(b) >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF:
		return mediaType{"image/jpeg", "image"}, true
	case has(0, "\x89PNG\r\n\x1a\n"):
		return mediaType{"image/png", "image"}, true
	case has(0, "GIF87a"), has(0, "GIF89a"):
		return mediaType{"image/gif", "image"}, true
	case has(0, "RIFF") && has(8, "WEBP"):
		return mediaType{"image/webp", "image"}, true
	case has(0, "wOF2"):
		return mediaType{"font/woff2", "font"}, true
	case has(0, "\x1a\x45\xdf\xa3"):
		return mediaType{"video/webm", "video"}, true
	case has(0, "OggS"):
		return mediaType{"audio/ogg", "audio"}, true
	case has(0, "ID3"), len(b) >= 2 && b[0] == 0xFF && (b[1]&0xE0) == 0xE0 && (b[1]&0x06) != 0:
		return mediaType{"audio/mpeg", "audio"}, true
	case has(4, "ftyp"):
		brand := ""
		if len(b) >= 12 {
			brand = string(b[8:12])
		}
		switch brand {
		case "avif", "avis":
			return mediaType{"image/avif", "image"}, true
		case "M4A ", "M4B ":
			return mediaType{"audio/mp4", "audio"}, true
		case "isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash", "MSNV", "M4V ":
			return mediaType{"video/mp4", "video"}, true
		}
	}
	return mediaType{}, false
}

// purposeKinds lists the kinds each purpose accepts.
var purposeKinds = map[string][]string{
	"avatar": {"image"}, "cover": {"image"}, "product": {"image"}, "service": {"image"}, "business": {"image"},
	"listing": {"image"}, "collection": {"image"}, "guestbook": {"image"},
	"site": {"image", "video", "audio", "font"}, "story": {"image", "video", "audio", "font"},
	"message": {"image", "video", "audio"},
}

// purposeScope is the initial access scope (data-model.md §5.6).
var purposeScope = map[string]string{
	"avatar": "public", "cover": "public", "product": "public", "service": "public", "business": "public",
	"listing": "public", "collection": "public", "site": "site", "story": "site", "message": "private",
	"guestbook": "private",
}

const maxPixels = 100_000_000 // decompression-bomb guard

// probeImage returns the dimensions of a raster image.
func probeImage(mime string, r io.Reader) (w, h int, ok bool) {
	var cfg image.Config
	var err error
	switch mime {
	case "image/jpeg":
		cfg, err = jpeg.DecodeConfig(r)
	case "image/png":
		cfg, err = png.DecodeConfig(r)
	case "image/gif":
		cfg, err = gif.DecodeConfig(r)
	case "image/webp":
		cfg, err = webp.DecodeConfig(r)
	case "image/avif":
		return avifDims(r)
	default:
		return 0, 0, false
	}
	if err != nil {
		return 0, 0, false
	}
	return cfg.Width, cfg.Height, true
}

// avifDims reads the `ispe` property box (ISO/IEC 23008-12) for the image size.
func avifDims(r io.Reader) (int, int, bool) {
	b, err := io.ReadAll(io.LimitReader(r, 1<<20))
	if err != nil {
		return 0, 0, false
	}
	i := bytes.Index(b, []byte("ispe"))
	if i < 0 || len(b) < i+16 {
		return 0, 0, false
	}
	w := int(binary.BigEndian.Uint32(b[i+8 : i+12]))
	h := int(binary.BigEndian.Uint32(b[i+12 : i+16]))
	return w, h, w > 0 && h > 0
}

// sanitizeImage re-encodes JPEG and PNG (dropping EXIF/GPS and every other metadata chunk) and strips EXIF/XMP
// chunks from WebP. GIF and AVIF are stored unchanged (no metadata re-encoder; see docs/status/A04.md).
func sanitizeImage(mime string, data []byte) ([]byte, error) {
	switch mime {
	case "image/jpeg":
		img, err := jpeg.Decode(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		var out bytes.Buffer
		if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 90}); err != nil {
			return nil, err
		}
		return out.Bytes(), nil
	case "image/png":
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		var out bytes.Buffer
		enc := png.Encoder{CompressionLevel: png.DefaultCompression}
		if err := enc.Encode(&out, img); err != nil {
			return nil, err
		}
		return out.Bytes(), nil
	case "image/webp":
		return stripWebPMetadata(data), nil
	}
	return data, nil
}

// stripWebPMetadata removes EXIF and XMP chunks from a RIFF/WebP container and clears the VP8X flags for them.
func stripWebPMetadata(data []byte) []byte {
	if len(data) < 12 {
		return data
	}
	out := make([]byte, 0, len(data))
	out = append(out, data[:12]...)
	for i := 12; i+8 <= len(data); {
		id := string(data[i : i+4])
		size := int(binary.LittleEndian.Uint32(data[i+4 : i+8]))
		end := i + 8 + size + size%2
		if end > len(data) {
			end = len(data)
		}
		chunk := data[i:end]
		switch id {
		case "EXIF", "XMP ":
			// drop
		case "VP8X":
			c := append([]byte(nil), chunk...)
			if len(c) > 8 {
				c[8] &^= 0x08 | 0x04 // EXIF and XMP flags
			}
			out = append(out, c...)
		default:
			out = append(out, chunk...)
		}
		i = end
	}
	binary.LittleEndian.PutUint32(out[4:8], uint32(len(out)-8))
	return out
}
