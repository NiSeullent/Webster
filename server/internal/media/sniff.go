package media

import (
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
		b, err := io.ReadAll(io.LimitReader(r, int64(kindLimit["image"])))
		if err != nil {
			return 0, 0, false
		}
		return avifSize(b)
	default:
		return 0, 0, false
	}
	if err != nil {
		return 0, 0, false
	}
	return cfg.Width, cfg.Height, true
}

