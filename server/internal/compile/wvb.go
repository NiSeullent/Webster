package compile

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"sort"
	"unicode/utf8"
)

// The server-side .wvb verifier: a Go port of decodeBundle (packages/wir/src/bundle.ts, wir.md §9.3). Step 8 is the
// closed-world WIR check of wirverify.go (ADR-0833) rather than a full port of validateWir: the compiler process is
// not trusted to have validated its own output. The steps and error codes are those of wir.md §9.3, in order.

// Limits (packages/wir/src/limits.ts WIR_LIMITS; keep in sync).
const (
	MaxBundleBytes       = 2 << 20  // maxBundleBytes
	MaxUncompressedBytes = 16 << 20 // maxUncompressedBytes
	maxJSONDepth         = 256 + 4  // WIR_LIMITS.maxJsonDepth + envelope
)

// BundleError is a verification failure with a wir.md §9.3 code.
type BundleError struct {
	Code    string // too_large | bad_gzip | too_large_uncompressed | bad_utf8 | bad_json | not_canonical | bad_envelope | unsupported_version | hash_mismatch | manifest_mismatch | invalid_wir
	Message string
}

func (e *BundleError) Error() string { return e.Code + ": " + e.Message }

func bundleErr(code, format string, args ...any) error {
	return &BundleError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// DecodeOptions are the expectations of DecodeBundle (zero values disable a check).
type DecodeOptions struct {
	MaxBundleBytes       int
	MaxUncompressedBytes int
	ExpectSiteID         string
	ExpectBuildID        string
	ExpectContentHash    string
}

// ManifestAsset is one manifest.assets entry.
type ManifestAsset struct {
	ID     string  `json:"id"`
	Path   string  `json:"path"`
	SHA256 *string `json:"sha256,omitempty"`
	Mime   *string `json:"mime,omitempty"`
	Bytes  *int64  `json:"bytes,omitempty"`
}

// BundleManifest is the .wvb manifest (camelCase: a TypeScript-side contract, ADR-0001 §3.1).
type BundleManifest struct {
	WIR         string            `json:"wir"`
	SiteID      string            `json:"siteId,omitempty"`
	BuildID     string            `json:"buildId,omitempty"`
	MinRuntime  string            `json:"minRuntime,omitempty"`
	Compiler    map[string]string `json:"compiler"`
	SourceHash  string            `json:"sourceHash"`
	ContentHash string            `json:"contentHash"`
	Sizes       struct {
		WIR     int64 `json:"wir"`
		Sources int64 `json:"sources"`
	} `json:"sizes"`
	Assets     []ManifestAsset     `json:"assets"`
	Pages      []map[string]string `json:"pages"`
	Components []string            `json:"components"`
	Forms      []string            `json:"forms"`
}

// PageInfo is a WIR page as the server indexes it (site_pages, ADR-0302).
type PageInfo struct {
	Key      string `json:"key"`
	Title    string `json:"title"`
	Slug     string `json:"slug"`
	Hidden   bool   `json:"hidden"`
	Position int    `json:"position"`
}

// SiteInfo is the WIR site metadata (wir.site) the server reads.
type SiteInfo struct {
	Title      string   `json:"title"`
	Kind       string   `json:"kind"`
	Lang       string   `json:"lang,omitempty"`
	Visibility string   `json:"visibility,omitempty"`
	Tags       []string `json:"tags,omitempty"`
	StoryHours int      `json:"story_hours,omitempty"`
}

// DecodedBundle is a verified bundle.
type DecodedBundle struct {
	Manifest     BundleManifest
	Pages        []PageInfo
	Site         SiteInfo
	WIRBytes     int
	BundleSHA256 string
}

var (
	shaRe     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	siteIDRe  = regexp.MustCompile(`^sit_[0-9A-HJKMNP-TV-Z]{26}$`)
	buildIDRe = regexp.MustCompile(`^bld_[0-9A-HJKMNP-TV-Z]{26}$`)
	semverRe  = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
	formIDRe  = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)
	pageKeyRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	slugRe    = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`)
)

// gunzipLimited inflates one gzip member, refusing more than max bytes (ISIZE pre-check and streaming check, so lying
// trailers and gzip bombs fail), trailing garbage and truncated streams.
func gunzipLimited(b []byte, max int) ([]byte, error) {
	if len(b) < 18 || b[0] != 0x1f || b[1] != 0x8b || b[2] != 8 {
		return nil, bundleErr("bad_gzip", "not a gzip (deflate) stream")
	}
	isize := binary.LittleEndian.Uint32(b[len(b)-4:])
	if int64(isize) > int64(max) {
		return nil, bundleErr("too_large_uncompressed", "declared uncompressed size %d > %d", isize, max)
	}
	br := bytes.NewReader(b)
	zr, err := gzip.NewReader(br)
	if err != nil {
		return nil, bundleErr("bad_gzip", "%v", err)
	}
	zr.Multistream(false)
	out, err := io.ReadAll(io.LimitReader(zr, int64(max)+1))
	if err != nil {
		return nil, bundleErr("bad_gzip", "%v", err)
	}
	if len(out) > max {
		return nil, bundleErr("too_large_uncompressed", "uncompressed size exceeds %d", max)
	}
	if br.Len() != 0 {
		return nil, bundleErr("bad_gzip", "trailing data after the gzip member")
	}
	return out, nil
}

func isObj(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	return m, ok
}

func isInt(v any) (int64, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	i, err := n.Int64()
	if err != nil || i < 0 || i > 1<<53 {
		return 0, false
	}
	return i, true
}

func onlyKeys(m map[string]any, allowed ...string) (string, bool) {
	ok := map[string]bool{}
	for _, a := range allowed {
		ok[a] = true
	}
	for k := range m {
		if !ok[k] {
			return k, false
		}
	}
	return "", true
}

func strList(v any) ([]string, bool) {
	arr, ok := v.([]any)
	if !ok {
		return nil, false
	}
	out := make([]string, len(arr))
	for i, x := range arr {
		s, ok := x.(string)
		if !ok {
			return nil, false
		}
		out[i] = s
	}
	return out, true
}

// checkManifest ports checkManifestShape.
func checkManifest(mv any) (BundleManifest, error) {
	var m BundleManifest
	fail := func(f string, a ...any) (BundleManifest, error) {
		return m, bundleErr("bad_envelope", "manifest: "+f, a...)
	}
	mm, ok := isObj(mv)
	if !ok {
		return fail("must be an object")
	}
	for _, k := range []string{"compiler", "sourceHash", "contentHash", "sizes", "assets", "pages", "components", "forms"} {
		if _, ok := mm[k]; !ok {
			return fail("missing %q", k)
		}
	}
	if k, ok := onlyKeys(mm, "wir", "siteId", "buildId", "minRuntime", "compiler", "sourceHash", "contentHash", "sizes", "assets", "pages", "components", "forms"); !ok {
		return fail("unknown property %q", k)
	}
	if w, _ := mm["wir"].(string); w != "1.0" {
		return m, bundleErr("unsupported_version", "manifest.wir %v is not supported", mm["wir"])
	}
	m.WIR = "1.0"
	if v, ok := mm["siteId"]; ok {
		s, _ := v.(string)
		if !siteIDRe.MatchString(s) {
			return fail("siteId must be sit_<ULID>")
		}
		m.SiteID = s
	}
	if v, ok := mm["buildId"]; ok {
		s, _ := v.(string)
		if !buildIDRe.MatchString(s) {
			return fail("buildId must be bld_<ULID>")
		}
		m.BuildID = s
	}
	if v, ok := mm["minRuntime"]; ok {
		s, _ := v.(string)
		if !semverRe.MatchString(s) {
			return fail("minRuntime must be MAJOR.MINOR.PATCH")
		}
		m.MinRuntime = s
	}
	if m.Components, ok = strList(mm["components"]); !ok {
		return fail("components must be a list of strings")
	}
	if m.Forms, ok = strList(mm["forms"]); !ok {
		return fail("forms must be a list of strings")
	}
	c, ok := isObj(mm["compiler"])
	if !ok || len(c) != 2 {
		return fail("compiler must be {name, version}")
	}
	name, ok1 := c["name"].(string)
	ver, ok2 := c["version"].(string)
	if !ok1 || !ok2 {
		return fail("compiler must be {name, version}")
	}
	m.Compiler = map[string]string{"name": name, "version": ver}
	if m.SourceHash, _ = mm["sourceHash"].(string); !shaRe.MatchString(m.SourceHash) {
		return fail("sourceHash must be sha256 hex")
	}
	if m.ContentHash, _ = mm["contentHash"].(string); !shaRe.MatchString(m.ContentHash) {
		return fail("contentHash must be sha256 hex")
	}
	s, ok := isObj(mm["sizes"])
	if !ok || len(s) != 2 {
		return fail("sizes must be {wir, sources}")
	}
	w, ok1 := isInt(s["wir"])
	src, ok2 := isInt(s["sources"])
	if !ok1 || !ok2 {
		return fail("sizes must be {wir, sources}")
	}
	m.Sizes.WIR, m.Sizes.Sources = w, src
	assets, ok := mm["assets"].([]any)
	if !ok {
		return fail("assets must be an array")
	}
	m.Assets = make([]ManifestAsset, 0, len(assets))
	for _, av := range assets {
		a, ok := isObj(av)
		if !ok {
			return fail("asset entries need id and path")
		}
		id, ok1 := a["id"].(string)
		p, ok2 := a["path"].(string)
		if !ok1 || !ok2 {
			return fail("asset entries need id and path")
		}
		if k, ok := onlyKeys(a, "id", "path", "sha256", "mime", "bytes"); !ok {
			return fail("asset: unknown property %q", k)
		}
		ma := ManifestAsset{ID: id, Path: p}
		if v, ok := a["sha256"].(string); ok {
			ma.SHA256 = &v
		}
		if v, ok := a["mime"].(string); ok {
			ma.Mime = &v
		}
		if v, ok := isInt(a["bytes"]); ok {
			ma.Bytes = &v
		}
		m.Assets = append(m.Assets, ma)
	}
	pages, ok := mm["pages"].([]any)
	if !ok {
		return fail("pages must be an array")
	}
	m.Pages = make([]map[string]string, 0, len(pages))
	for _, pv := range pages {
		p, ok := isObj(pv)
		id, ok1 := p["id"].(string)
		t, ok2 := p["title"].(string)
		if !ok || !ok1 || !ok2 || len(p) != 2 {
			return fail("page entries must be {id, title}")
		}
		m.Pages = append(m.Pages, map[string]string{"id": id, "title": t})
	}
	return m, nil
}

// walkElements calls fn for every `{n:"el", type}` node anywhere below v (the port of usedSystemComponents /
// declaredForms, which walk every nested value of wir.pages and wir.components).
func walkElements(v any, fn func(el map[string]any)) {
	switch x := v.(type) {
	case []any:
		for _, e := range x {
			walkElements(e, fn)
		}
	case map[string]any:
		if x["n"] == "el" {
			if _, ok := x["type"].(string); ok {
				fn(x)
			}
		}
		for _, e := range x {
			walkElements(e, fn)
		}
	}
}

func sortedUnique(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sortUTF16(out)
	return out
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func optStrEq(a *string, v any) bool {
	s, ok := v.(string)
	if a == nil {
		return v == nil
	}
	return ok && s == *a
}

// DecodeBundle verifies .wvb bytes per wir.md §9.3 and returns the manifest and the page/site indexes.
func DecodeBundle(b []byte, o DecodeOptions) (*DecodedBundle, error) {
	maxBundle, maxRaw := o.MaxBundleBytes, o.MaxUncompressedBytes
	if maxBundle <= 0 {
		maxBundle = MaxBundleBytes
	}
	if maxRaw <= 0 {
		maxRaw = MaxUncompressedBytes
	}
	// 1.
	if len(b) > maxBundle {
		return nil, bundleErr("too_large", "bundle is %d bytes (> %d)", len(b), maxBundle)
	}
	// 2.
	raw, err := gunzipLimited(b, maxRaw)
	if err != nil {
		return nil, err
	}
	// 3.
	if !utf8.Valid(raw) {
		return nil, bundleErr("bad_utf8", "payload is not valid UTF-8")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return nil, bundleErr("bad_json", "%v", err)
	}
	if dec.More() {
		return nil, bundleErr("bad_json", "unexpected data after the JSON value")
	}
	// 4.
	canon, err := CanonicalJSON(parsed, maxJSONDepth)
	if err != nil {
		return nil, bundleErr("bad_json", "%v", err)
	}
	if !bytes.Equal(canon, raw) {
		return nil, bundleErr("not_canonical", "bundle payload is not canonical JSON")
	}
	// 5.
	env, ok := isObj(parsed)
	if !ok {
		return nil, bundleErr("bad_envelope", "envelope must be an object")
	}
	if k, ok := onlyKeys(env, "format", "version", "manifest", "wir"); !ok {
		return nil, bundleErr("bad_envelope", "unknown envelope property %q", k)
	}
	if env["format"] != "wvb" {
		return nil, bundleErr("bad_envelope", `format must be "wvb"`)
	}
	if v, ok := env["version"].(json.Number); !ok || v.String() != "1" {
		return nil, bundleErr("unsupported_version", "bundle version %v is not supported", env["version"])
	}
	man, err := checkManifest(env["manifest"])
	if err != nil {
		return nil, err
	}
	wir, ok := isObj(env["wir"])
	if !ok {
		return nil, bundleErr("bad_envelope", "wir must be an object")
	}
	if wv, _ := wir["wir"].(string); wv != man.WIR {
		return nil, bundleErr("manifest_mismatch", "manifest.wir differs from wir.wir")
	}
	// 6.
	wirBytes, err := CanonicalJSON(wir, maxJSONDepth)
	if err != nil {
		return nil, bundleErr("bad_json", "%v", err)
	}
	contentHash := sha256Hex(wirBytes)
	if contentHash != man.ContentHash {
		return nil, bundleErr("hash_mismatch", "contentHash does not match the canonical WIR")
	}
	if o.ExpectContentHash != "" && o.ExpectContentHash != contentHash {
		return nil, bundleErr("hash_mismatch", "contentHash differs from the expected value")
	}
	// 7.
	if man.Sizes.WIR != int64(len(wirBytes)) {
		return nil, bundleErr("manifest_mismatch", "sizes.wir does not match")
	}
	if o.ExpectSiteID != "" && man.SiteID != o.ExpectSiteID {
		return nil, bundleErr("manifest_mismatch", "siteId differs from the expected value")
	}
	if o.ExpectBuildID != "" && man.BuildID != o.ExpectBuildID {
		return nil, bundleErr("manifest_mismatch", "buildId differs from the expected value")
	}
	// Structural WIR checks needed for the indexes (8. invalid_wir for anything the server cannot index).
	pagesV, ok := wir["pages"].([]any)
	if !ok {
		return nil, bundleErr("invalid_wir", "wir.pages must be an array")
	}
	assetsV, ok := wir["assets"].([]any)
	if !ok {
		return nil, bundleErr("invalid_wir", "wir.assets must be an array")
	}
	if _, ok := isObj(wir["components"]); !ok {
		return nil, bundleErr("invalid_wir", "wir.components must be an object")
	}
	site, ok := isObj(wir["site"])
	if !ok {
		return nil, bundleErr("invalid_wir", "wir.site must be an object")
	}
	out := &DecodedBundle{Manifest: man, WIRBytes: len(wirBytes), BundleSHA256: sha256Hex(b)}
	out.Site.Title, _ = site["title"].(string)
	out.Site.Kind, _ = site["kind"].(string)
	out.Site.Lang, _ = site["lang"].(string)
	out.Site.Visibility, _ = site["visibility"].(string)
	if tags, ok := strList(site["tags"]); ok {
		out.Site.Tags = tags
	}
	if h, ok := isInt(site["storyHours"]); ok {
		out.Site.StoryHours = int(h)
	}
	keys, slugs := map[string]bool{}, map[string]bool{}
	for i, pv := range pagesV {
		p, ok := isObj(pv)
		if !ok {
			return nil, bundleErr("invalid_wir", "wir.pages[%d] must be an object", i)
		}
		pi := PageInfo{Position: i}
		pi.Key, _ = p["id"].(string)
		pi.Title, _ = p["title"].(string)
		pi.Slug, _ = p["slug"].(string)
		if opts, ok := isObj(p["options"]); ok {
			pi.Hidden, _ = opts["hidden"].(bool)
		}
		if !pageKeyRe.MatchString(pi.Key) || keys[pi.Key] {
			return nil, bundleErr("invalid_wir", "wir.pages[%d].id is invalid or duplicate", i)
		}
		if !slugRe.MatchString(pi.Slug) || slugs[pi.Slug] {
			return nil, bundleErr("invalid_wir", "wir.pages[%d].slug is invalid or duplicate", i)
		}
		if utf8.RuneCountInString(pi.Title) > 120 {
			return nil, bundleErr("invalid_wir", "wir.pages[%d].title is longer than 120 characters", i)
		}
		keys[pi.Key], slugs[pi.Slug] = true, true
		out.Pages = append(out.Pages, pi)
	}
	if len(out.Pages) == 0 || len(out.Pages) > 50 {
		return nil, bundleErr("invalid_wir", "a site has 1 to 50 pages")
	}
	// manifest.pages = wir.pages projections.
	if len(man.Pages) != len(out.Pages) {
		return nil, bundleErr("manifest_mismatch", "manifest.pages does not match wir.pages")
	}
	for i, p := range out.Pages {
		if man.Pages[i]["id"] != p.Key || man.Pages[i]["title"] != p.Title {
			return nil, bundleErr("manifest_mismatch", "manifest.pages does not match wir.pages")
		}
	}
	// manifest.assets = wir.assets projections (same order, same values, same presence).
	if len(man.Assets) != len(assetsV) {
		return nil, bundleErr("manifest_mismatch", "manifest.assets does not match wir.assets")
	}
	for i, av := range assetsV {
		a, ok := isObj(av)
		ma := man.Assets[i]
		if !ok || a["id"] != ma.ID || a["path"] != ma.Path || !optStrEq(ma.SHA256, a["sha256"]) || !optStrEq(ma.Mime, a["mime"]) {
			return nil, bundleErr("manifest_mismatch", "manifest.assets does not match wir.assets")
		}
		bv, hasB := a["bytes"]
		if (ma.Bytes == nil) != !hasB {
			return nil, bundleErr("manifest_mismatch", "manifest.assets does not match wir.assets")
		}
		if hasB {
			n, ok := isInt(bv)
			if !ok || n != *ma.Bytes {
				return nil, bundleErr("manifest_mismatch", "manifest.assets does not match wir.assets")
			}
		}
	}
	// manifest.components and manifest.forms.
	comps, forms := map[string]bool{}, map[string]bool{}
	collect := func(el map[string]any) {
		t := el["type"].(string)
		comps[t] = true
		if t != "Form" {
			return
		}
		props, ok := isObj(el["props"])
		if !ok {
			return
		}
		id, ok := isObj(props["id"])
		if !ok || id["k"] != "lit" || id["t"] != "string" {
			return
		}
		if s, ok := id["v"].(string); ok && formIDRe.MatchString(s) {
			forms[s] = true
		}
	}
	walkElements(wir["pages"], collect)
	walkElements(wir["components"], collect)
	if !equalStrings(sortedUnique(comps), man.Components) {
		return nil, bundleErr("manifest_mismatch", "manifest.components does not match the components used in wir")
	}
	if !equalStrings(sortedUnique(forms), man.Forms) {
		return nil, bundleErr("manifest_mismatch", "manifest.forms does not match the Form ids declared in wir")
	}
	if len(man.Forms) > 500 {
		return nil, bundleErr("invalid_wir", "more than 500 forms")
	}
	// 8. The closed-world WIR check (ADR-0833): the compiler process is not trusted to have validated its output.
	if err := VerifyWIR(wir); err != nil {
		return nil, err
	}
	sort.Strings(man.Forms) // already sorted (ASCII ids); defensive for the text[] column
	out.Manifest = man
	return out, nil
}

// IsBundleError reports whether err is a verification failure.
func IsBundleError(err error) bool {
	var be *BundleError
	return errors.As(err, &be)
}
