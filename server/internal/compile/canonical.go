package compile

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

// Canonical JSON (wir.md §9.1), the Go port of packages/wir/src/canonical.ts: object members sorted by UTF-16 code
// units, no whitespace, strings escaped exactly as ECMAScript JSON.stringify does, numbers in ECMAScript
// Number::toString form, -0 written as 0, NaN/Infinity rejected.

// errCanonical is returned for values canonical JSON cannot represent.
var errCanonical = errors.New("canonical json")

// CanonicalJSON serialises v (nil, bool, string, float64, int, json.Number, []any, map[string]any and the typed
// slices/maps used by this package) canonically. maxDepth bounds nesting (0 = 512).
func CanonicalJSON(v any, maxDepth int) ([]byte, error) {
	if maxDepth <= 0 {
		maxDepth = 512
	}
	var b bytes.Buffer
	if err := writeCanonical(&b, v, 0, maxDepth); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

func writeCanonical(b *bytes.Buffer, v any, depth, maxDepth int) error {
	if depth > maxDepth {
		return fmt.Errorf("%w: nesting deeper than %d", errCanonical, maxDepth)
	}
	switch x := v.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		if x {
			b.WriteString("true")
		} else {
			b.WriteString("false")
		}
	case string:
		writeJSString(b, x)
	case json.Number:
		f, err := strconv.ParseFloat(string(x), 64)
		if err != nil {
			return fmt.Errorf("%w: number %s: %v", errCanonical, x, err)
		}
		s, err := esNumber(f)
		if err != nil {
			return err
		}
		b.WriteString(s)
	case float64:
		s, err := esNumber(x)
		if err != nil {
			return err
		}
		b.WriteString(s)
	case int:
		b.WriteString(strconv.Itoa(x))
	case int64:
		b.WriteString(strconv.FormatInt(x, 10))
	case []any:
		b.WriteByte('[')
		for i, e := range x {
			if i > 0 {
				b.WriteByte(',')
			}
			if err := writeCanonical(b, e, depth+1, maxDepth); err != nil {
				return err
			}
		}
		b.WriteByte(']')
	case []string:
		b.WriteByte('[')
		for i, e := range x {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJSString(b, e)
		}
		b.WriteByte(']')
	case []map[string]any:
		b.WriteByte('[')
		for i, e := range x {
			if i > 0 {
				b.WriteByte(',')
			}
			if err := writeCanonical(b, e, depth+1, maxDepth); err != nil {
				return err
			}
		}
		b.WriteByte(']')
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sortUTF16(keys)
		b.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJSString(b, k)
			b.WriteByte(':')
			if err := writeCanonical(b, x[k], depth+1, maxDepth); err != nil {
				return err
			}
		}
		b.WriteByte('}')
	case map[string]string:
		m := make(map[string]any, len(x))
		for k, s := range x {
			m[k] = s
		}
		return writeCanonical(b, m, depth, maxDepth)
	default:
		return fmt.Errorf("%w: unsupported value of type %T", errCanonical, v)
	}
	return nil
}

// sortUTF16 sorts strings by UTF-16 code units (ECMAScript Array.prototype.sort default order).
func sortUTF16(keys []string) {
	sort.Slice(keys, func(i, j int) bool { return lessUTF16(keys[i], keys[j]) })
}

func lessUTF16(a, b string) bool {
	if isASCII(a) && isASCII(b) {
		return a < b
	}
	ua, ub := utf16.Encode([]rune(a)), utf16.Encode([]rune(b))
	for i := 0; i < len(ua) && i < len(ub); i++ {
		if ua[i] != ub[i] {
			return ua[i] < ub[i]
		}
	}
	return len(ua) < len(ub)
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

const hexDigits = "0123456789abcdef"

// writeJSString writes s as ECMAScript JSON.stringify does: `"` and `\` escaped, U+0000–U+001F as \b \f \n \r \t or
// \u00xx (lowercase hex), everything else (including U+2028/U+2029, `/`, `<`, non-ASCII) literally.
func writeJSString(b *bytes.Buffer, s string) {
	b.WriteByte('"')
	start := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 0x20 && c != '"' && c != '\\' {
			continue
		}
		b.WriteString(s[start:i])
		switch c {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			b.WriteString(`\u00`)
			b.WriteByte(hexDigits[c>>4])
			b.WriteByte(hexDigits[c&0xF])
		}
		start = i + 1
	}
	b.WriteString(s[start:])
	b.WriteByte('"')
}

// esNumber formats f as ECMAScript Number::toString (ECMA-262 §6.1.6.1.20).
func esNumber(f float64) (string, error) {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return "", fmt.Errorf("%w: non-finite number", errCanonical)
	}
	if f == 0 {
		return "0", nil
	}
	if f < 0 {
		s, err := esNumber(-f)
		return "-" + s, err
	}
	// Shortest round-trip digits and the scientific exponent.
	e := strconv.FormatFloat(f, 'e', -1, 64) // d.ddddde±XX
	mant, exp, _ := strings.Cut(e, "e")
	digits := strings.Replace(mant, ".", "", 1)
	x, _ := strconv.Atoi(exp)
	k := len(digits)
	n := x + 1
	switch {
	case k <= n && n <= 21:
		return digits + strings.Repeat("0", n-k), nil
	case 0 < n && n <= 21:
		return digits[:n] + "." + digits[n:], nil
	case -6 < n && n <= 0:
		return "0." + strings.Repeat("0", -n) + digits, nil
	}
	sign := "+"
	if n-1 < 0 {
		sign = "-"
	}
	ex := n - 1
	if ex < 0 {
		ex = -ex
	}
	if k == 1 {
		return digits + "e" + sign + strconv.Itoa(ex), nil
	}
	return digits[:1] + "." + digits[1:] + "e" + sign + strconv.Itoa(ex), nil
}

// sha256Hex returns the lowercase hex SHA-256 of b.
func sha256Hex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// SourceFile is one project source file.
type SourceFile struct {
	Path    string `json:"path"`
	Kind    string `json:"kind"`
	Content string `json:"content"`
}

// SourceHash is manifest.sourceHash (wir.md §9.4, the port of computeSourceHash): sha256 hex of the canonical JSON of
// [{path, sha256}] over the files sorted by path (UTF-16 order), plus the total source bytes.
func SourceHash(files []SourceFile) (hash string, sourceBytes int, err error) {
	paths := make([]string, len(files))
	byPath := make(map[string]string, len(files))
	for i, f := range files {
		if _, dup := byPath[f.Path]; dup {
			return "", 0, fmt.Errorf("duplicate source path %s", f.Path)
		}
		paths[i] = f.Path
		byPath[f.Path] = f.Content
		sourceBytes += len(f.Content)
	}
	sortUTF16(paths)
	entries := make([]any, len(paths))
	for i, p := range paths {
		entries[i] = map[string]any{"path": p, "sha256": sha256Hex([]byte(byPath[p]))}
	}
	b, err := CanonicalJSON(entries, 0)
	if err != nil {
		return "", 0, err
	}
	return sha256Hex(b), sourceBytes, nil
}

// AssetBindingRef is one entry of site_versions.source.assets.
type AssetBindingRef struct {
	Path    string `json:"path"`
	AssetID string `json:"asset_id"`
}

// AssetBindingsHash is site_builds.asset_bindings_hash: sha256 hex of the canonical JSON of [{asset_id, path}] sorted
// by path (ADR-0306; sourceHash does not cover asset bindings).
func AssetBindingsHash(refs []AssetBindingRef) string {
	sorted := append([]AssetBindingRef(nil), refs...)
	sort.Slice(sorted, func(i, j int) bool { return lessUTF16(sorted[i].Path, sorted[j].Path) })
	entries := make([]any, len(sorted))
	for i, r := range sorted {
		entries[i] = map[string]any{"path": r.Path, "asset_id": r.AssetID}
	}
	b, _ := CanonicalJSON(entries, 0)
	return sha256Hex(b)
}
