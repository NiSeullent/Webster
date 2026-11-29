package compile

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// The server-side WIR verifier (ADR-0833, wir.md W-3/W-4 and §8). DecodeBundle used to stop after the envelope and
// manifest checks because "validateWir already ran inside the sandbox" — but that is the very process the sandbox
// distrusts: a compiler that is buggy or compromised could hand back a canonical, correctly hashed bundle with
// anything in it. VerifyWIR is the Go-side closed-world check every stored bundle passes:
//
//   - exact shapes: every object of §3–§7 may carry only its own properties, discriminators (`n`, `k`, `s`, `t`) are
//     closed sets, enums are closed;
//   - system components, their props, events and slots come from @webster/components; anything else — `onclick`,
//     `html`, `style`, renderer-internal names like `linkHref` — is rejected;
//   - statements are the closed set of §6.2, `invoke` names one of the 17 platform actions, `call` builtins exist
//     with their arity;
//   - URL literals (`t:"url"`, literal values of url-typed props, `open`/`share url` literals) use an allowed scheme
//     (https, http, mailto, tel, webster), no userinfo, no control characters, ≤ 2 048 characters;
//   - user components exist, their use graph is acyclic, slot outlets and events are declared;
//   - limits of §10 (node/expression depth, total size, pages, components, assets, tokens, string length).
//
// Referential checks that cannot lead to a privilege (scopes of variables, type-alias acyclicity, token existence)
// stay with validateWir in the compiler and the runtime, which re-validates every bundle it loads.

//go:embed wirsets.json
var wirSetsJSON []byte

type wirSets struct {
	WIRVersion      string            `json:"wirVersion"`
	PlatformActions []string          `json:"platformActions"`
	Builtins        map[string][2]int `json:"builtins"`
	TokenCategories []string          `json:"tokenCategories"`
	LengthUnits     []string          `json:"lengthUnits"`
	BinaryOps       []string          `json:"binaryOps"`
	SiteKinds       []string          `json:"siteKinds"`
	Visibilities    []string          `json:"visibilities"`
	Transitions     []string          `json:"transitions"`
	Limits          map[string]int    `json:"limits"`
	Components      map[string]struct {
		Props  map[string]string `json:"props"`
		Events []string          `json:"events"`
		Slots  []string          `json:"slots"`
	} `json:"components"`
}

var wirSet = func() wirSets {
	var s wirSets
	if err := json.Unmarshal(wirSetsJSON, &s); err != nil {
		panic("compile: wirsets.json: " + err.Error())
	}
	return s
}()

func setOf(xs ...string) map[string]bool {
	m := make(map[string]bool, len(xs))
	for _, x := range xs {
		m[x] = true
	}
	return m
}

var (
	wirPlatformActions = setOf(wirSet.PlatformActions...)
	wirTokenCats       = setOf(wirSet.TokenCategories...)
	wirLengthUnits     = setOf(wirSet.LengthUnits...)
	wirBinaryOps       = setOf(wirSet.BinaryOps...)
	wirSiteKinds       = setOf(wirSet.SiteKinds...)
	wirVisibilities    = setOf(wirSet.Visibilities...)
	wirTransitions     = setOf(wirSet.Transitions...)
	wirColorModes      = setOf("auto", "light", "dark")
	wirPrimitiveTypes  = setOf("bool", "int", "float", "string", "color", "length", "duration", "angle", "url", "image",
		"video", "audio", "asset", "shadow", "textstyle", "element", "none")
	wirScopes        = setOf("const", "site", "page", "prop", "comp", "local")
	wirTargetScopes  = setOf("site", "page", "comp")
	wirToastTones    = setOf("neutral", "info", "success", "warning", "danger")
	wirNavigateTo    = setOf("page", "next", "prev", "first", "last")
	wirShareTargets  = setOf("site", "page", "story", "url")
	wirAssetKinds    = setOf("image", "video", "audio", "font", "file")
	wirModeKeys      = setOf("dark", "highContrast", "dark+highContrast")
	wirURLSchemes    = setOf("https", "http", "mailto", "tel", "webster")
	identRe          = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	qualifiedRe      = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)*$`)
	assetIDRe        = regexp.MustCompile(`^(ast_[0-9A-HJKMNP-TV-Z]{26}|a[0-9]{1,6})$`)
	tokenKeyRe       = regexp.MustCompile(`^([a-z]+)\.[A-Za-z0-9_.-]{1,64}$`)
	urlSchemeRe      = regexp.MustCompile(`^([A-Za-z][A-Za-z0-9+.-]*):`)
	fontFamilyBadRe  = regexp.MustCompile(`[;{}<>"\\@\x00-\x1f\x7f]|(?i)url\(|expression\(`)
	maxWIRURLLength  = 2048
	wirMaxNodeDepth  = limitOr("maxNodeDepth", 64)
	wirMaxExprDepth  = limitOr("maxExprDepth", 64)
	wirMaxTotalNodes = limitOr("maxTotalNodes", 200_000)
	wirMaxPages      = limitOr("maxPages", 50)
	wirMaxComponents = limitOr("maxComponents", 500)
	wirMaxAssets     = limitOr("maxAssets", 1000)
	wirMaxTokens     = limitOr("maxTokens", 2000)
	wirMaxString     = limitOr("maxStringLength", 65536)
)

func limitOr(k string, d int) int {
	if v, ok := wirSet.Limits[k]; ok && v > 0 {
		return v
	}
	return d
}

// wirInvalid aborts the walk (recovered in VerifyWIR).
type wirInvalid struct{ path, msg string }

type wirVerifier struct {
	total      int
	components map[string]map[string]any // user components by name
	uses       map[string]map[string]bool
	current    string // component whose body is walked ("" = pages / site)
}

// VerifyWIR checks a decoded WIR document (json.Number numbers, as DecodeBundle parses it). It returns a
// BundleError with code invalid_wir naming the JSON pointer of the first violation.
func VerifyWIR(doc map[string]any) (err error) {
	v := &wirVerifier{components: map[string]map[string]any{}, uses: map[string]map[string]bool{}}
	defer func() {
		if r := recover(); r != nil {
			inv, ok := r.(wirInvalid)
			if !ok {
				panic(r)
			}
			err = bundleErr("invalid_wir", "%s: %s", inv.path, inv.msg)
		}
	}()
	v.document(doc)
	return nil
}

func (v *wirVerifier) fail(path, format string, args ...any) {
	panic(wirInvalid{path: path, msg: fmt.Sprintf(format, args...)})
}

func ptr(path string, key any) string {
	switch k := key.(type) {
	case int:
		return path + "/" + strconv.Itoa(k)
	case string:
		return path + "/" + strings.ReplaceAll(strings.ReplaceAll(k, "~", "~0"), "/", "~1")
	}
	return path
}

// obj requires an object with exactly the allowed keys (required ones must be present).
func (v *wirVerifier) obj(x any, path string, required []string, optional ...string) map[string]any {
	m, ok := x.(map[string]any)
	if !ok {
		v.fail(path, "must be an object")
	}
	for _, k := range required {
		if _, ok := m[k]; !ok {
			v.fail(path, "missing property %q", k)
		}
	}
	for k := range m {
		if !contains(required, k) && !contains(optional, k) {
			v.fail(ptr(path, k), "unknown property")
		}
	}
	return m
}

// listOf returns x as an array, or nil (for lookups into parts that are verified elsewhere).
func listOf(x any) []any {
	a, _ := x.([]any)
	return a
}

func contains(xs []string, x string) bool {
	for _, y := range xs {
		if y == x {
			return true
		}
	}
	return false
}

func (v *wirVerifier) arr(x any, path string, max int) []any {
	a, ok := x.([]any)
	if !ok {
		v.fail(path, "must be an array")
	}
	if max > 0 && len(a) > max {
		v.fail(path, "more than %d entries", max)
	}
	return a
}

func (v *wirVerifier) str(x any, path string) string {
	s, ok := x.(string)
	if !ok {
		v.fail(path, "must be a string")
	}
	v.checkString(s, path)
	return s
}

func (v *wirVerifier) checkString(s, path string) {
	if len(s) > wirMaxString { // fast path: UTF-8 bytes ≥ UTF-16 units / 1 only when ASCII-heavy; count exactly below
		if n := utf16Len(s); n > wirMaxString {
			v.fail(path, "string longer than %d UTF-16 code units", wirMaxString)
		}
	}
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		n += len(utf16.Encode([]rune{r}))
	}
	return n
}

func (v *wirVerifier) enum(x any, path string, set map[string]bool) string {
	s := v.str(x, path)
	if !set[s] {
		v.fail(path, "%q is not allowed here", s)
	}
	return s
}

func (v *wirVerifier) ident(x any, path string) string {
	s := v.str(x, path)
	if !identRe.MatchString(s) {
		v.fail(path, "%q is not an identifier", s)
	}
	return s
}

func (v *wirVerifier) qualified(x any, path string) string {
	s := v.str(x, path)
	if !qualifiedRe.MatchString(s) {
		v.fail(path, "%q is not a (module-qualified) identifier", s)
	}
	return s
}

func (v *wirVerifier) boolean(x any, path string) {
	if _, ok := x.(bool); !ok {
		v.fail(path, "must be a bool")
	}
}

func (v *wirVerifier) number(x any, path string) float64 {
	n, ok := x.(json.Number)
	if !ok {
		v.fail(path, "must be a number")
	}
	f, err := n.Float64()
	if err != nil {
		v.fail(path, "invalid number")
	}
	return f
}

func (v *wirVerifier) integer(x any, path string, lo, hi int64) int64 {
	n, ok := isInt(x)
	if !ok || n < lo || n > hi {
		v.fail(path, "must be an integer in %d..%d", lo, hi)
	}
	return n
}

func (v *wirVerifier) count(path string) {
	v.total++
	if v.total > wirMaxTotalNodes {
		v.fail(path, "more than %d nodes, expressions and statements", wirMaxTotalNodes)
	}
}

// anyJSON walks an arbitrary JSON value (design tokens, literal records) for the string limit.
func (v *wirVerifier) anyJSON(x any, path string) {
	switch t := x.(type) {
	case string:
		v.checkString(t, path)
	case []any:
		for i, e := range t {
			v.anyJSON(e, ptr(path, i))
		}
	case map[string]any:
		for k, e := range t {
			v.checkString(k, path)
			v.anyJSON(e, ptr(path, k))
		}
	}
}

/* -- document -------------------------------------------------------------- */

func (v *wirVerifier) document(doc map[string]any) {
	v.obj(doc, "", []string{"wir", "lang", "site", "design", "types", "consts", "state", "actions", "components", "pages", "assets"}, "sources")
	if doc["wir"] != wirSet.WIRVersion {
		v.fail("/wir", "unsupported WIR version %v", doc["wir"])
	}
	v.str(doc["lang"], "/lang")
	v.site(doc["site"])
	v.design(doc["design"])
	types, ok := doc["types"].(map[string]any)
	if !ok {
		v.fail("/types", "must be an object")
	}
	for name, t := range types {
		v.qualified(name, "/types")
		v.typ(t, ptr("/types", name), 0)
	}
	for i, c := range v.arr(doc["consts"], "/consts", 0) {
		p := ptr("/consts", i)
		m := v.obj(c, p, []string{"name", "type", "value"})
		v.qualified(m["name"], p+"/name")
		v.typ(m["type"], p+"/type", 0)
		v.expr(m["value"], p+"/value", 0)
	}
	v.stateVars(doc["state"], "/state")
	v.actions(doc["actions"], "/actions")
	comps, ok := doc["components"].(map[string]any)
	if !ok {
		v.fail("/components", "must be an object")
	}
	if len(comps) > wirMaxComponents {
		v.fail("/components", "more than %d components", wirMaxComponents)
	}
	for name, c := range comps {
		p := ptr("/components", name)
		m := v.obj(c, p, []string{"name", "params", "events", "slots", "state", "actions", "body"}, "source")
		if m["name"] != name {
			v.fail(p+"/name", "must equal the key")
		}
		v.qualified(name, p+"/name")
		if _, sys := wirSet.Components[name]; sys {
			v.fail(p+"/name", "a user component may not shadow the system component %s", name)
		}
		v.components[name] = m
	}
	for name, m := range v.components {
		p := ptr("/components", name)
		v.params(m["params"], p+"/params")
		for i, e := range v.arr(m["events"], p+"/events", 0) {
			ep := ptr(p+"/events", i)
			em := v.obj(e, ep, []string{"name", "params"})
			v.ident(em["name"], ep+"/name")
			v.params(em["params"], ep+"/params")
		}
		for i, s := range v.arr(m["slots"], p+"/slots", 0) {
			v.ident(s, ptr(p+"/slots", i))
		}
		if src, ok := m["source"]; ok {
			v.integer(src, p+"/source", 0, 1<<20)
		}
		v.current = name
		v.uses[name] = map[string]bool{}
		v.stateVars(m["state"], p+"/state")
		v.actions(m["actions"], p+"/actions")
		v.nodes(m["body"], p+"/body", 0)
		v.current = ""
	}
	v.acyclic()
	pages := v.arr(doc["pages"], "/pages", wirMaxPages)
	if len(pages) == 0 {
		v.fail("/pages", "a site has at least one page")
	}
	for i, pg := range pages {
		p := ptr("/pages", i)
		m := v.obj(pg, p, []string{"id", "title", "slug", "state", "actions", "body"}, "options", "span")
		v.ident(m["id"], p+"/id")
		v.str(m["title"], p+"/title")
		v.str(m["slug"], p+"/slug")
		if o, ok := m["options"]; ok {
			om := v.obj(o, p+"/options", nil, "transition", "colorMode", "hidden")
			if t, ok := om["transition"]; ok {
				v.enum(t, p+"/options/transition", wirTransitions)
			}
			if c, ok := om["colorMode"]; ok {
				v.enum(c, p+"/options/colorMode", wirColorModes)
			}
			if h, ok := om["hidden"]; ok {
				v.boolean(h, p+"/options/hidden")
			}
		}
		if s, ok := m["span"]; ok {
			v.span(s, p+"/span")
		}
		v.stateVars(m["state"], p+"/state")
		v.actions(m["actions"], p+"/actions")
		v.nodes(m["body"], p+"/body", 0)
	}
	v.assets(doc["assets"])
	if s, ok := doc["sources"]; ok {
		for i, x := range v.arr(s, "/sources", 10_000) {
			v.str(x, ptr("/sources", i))
		}
	}
}

func (v *wirVerifier) site(x any) {
	m := v.obj(x, "/site", []string{"title", "kind", "lang"}, "description", "visibility", "cover", "tags", "template", "storyHours")
	v.str(m["title"], "/site/title")
	v.enum(m["kind"], "/site/kind", wirSiteKinds)
	v.str(m["lang"], "/site/lang")
	if d, ok := m["description"]; ok {
		v.str(d, "/site/description")
	}
	if vis, ok := m["visibility"]; ok {
		v.enum(vis, "/site/visibility", wirVisibilities)
	}
	if c, ok := m["cover"]; ok {
		cm := v.obj(c, "/site/cover", []string{"k", "id"})
		if cm["k"] != "asset" {
			v.fail("/site/cover/k", "must be asset")
		}
		v.str(cm["id"], "/site/cover/id")
	}
	if t, ok := m["tags"]; ok {
		for i, tag := range v.arr(t, "/site/tags", 10) {
			v.str(tag, ptr("/site/tags", i))
		}
	}
	if t, ok := m["template"]; ok {
		tm := v.obj(t, "/site/template", []string{"name", "from"})
		v.str(tm["name"], "/site/template/name")
		v.str(tm["from"], "/site/template/from")
	}
	if h, ok := m["storyHours"]; ok {
		v.integer(h, "/site/storyHours", 1, 168)
	}
}

func (v *wirVerifier) design(x any) {
	m := v.obj(x, "/design", []string{"name", "chain", "baseVersion", "supports", "colorMode", "fonts", "tokens", "modes"})
	v.qualified(m["name"], "/design/name")
	for i, c := range v.arr(m["chain"], "/design/chain", 9) {
		v.qualified(c, ptr("/design/chain", i))
	}
	v.str(m["baseVersion"], "/design/baseVersion")
	sm := v.obj(m["supports"], "/design/supports", []string{"dark"})
	v.boolean(sm["dark"], "/design/supports/dark")
	v.enum(m["colorMode"], "/design/colorMode", wirColorModes)
	for i, f := range v.arr(m["fonts"], "/design/fonts", 64) {
		p := ptr("/design/fonts", i)
		fm := v.obj(f, p, []string{"family", "source", "weights", "italic"}, "ref")
		v.fontFamily(fm["family"], p+"/family")
		v.enum(fm["source"], p+"/source", setOf("catalog", "asset"))
		if r, ok := fm["ref"]; ok {
			v.str(r, p+"/ref")
		}
		for j, w := range v.arr(fm["weights"], p+"/weights", 16) {
			v.integer(w, ptr(p+"/weights", j), 1, 1000)
		}
		v.boolean(fm["italic"], p+"/italic")
	}
	tokens := 0
	table := func(t any, path string) {
		tm, ok := t.(map[string]any)
		if !ok {
			v.fail(path, "must be an object")
		}
		for k, val := range tm {
			tokens++
			mm := tokenKeyRe.FindStringSubmatch(k)
			if mm == nil || !wirTokenCats[mm[1]] {
				v.fail(ptr(path, k), "unknown token key")
			}
			if mm[1] == "font" {
				switch fv := val.(type) {
				case string:
					v.fontFamily(fv, ptr(path, k))
				case []any:
					for i, f := range fv {
						v.fontFamily(f, ptr(ptr(path, k), i))
					}
				default:
					v.fail(ptr(path, k), "font tokens are family names")
				}
			}
			v.anyJSON(val, ptr(path, k))
		}
	}
	table(m["tokens"], "/design/tokens")
	modes, ok := m["modes"].(map[string]any)
	if !ok {
		v.fail("/design/modes", "must be an object")
	}
	for k, t := range modes {
		if !wirModeKeys[k] {
			v.fail(ptr("/design/modes", k), "unknown mode")
		}
		table(t, ptr("/design/modes", k))
	}
	if tokens > wirMaxTokens {
		v.fail("/design/tokens", "more than %d design tokens", wirMaxTokens)
	}
}

// fontFamily rejects family names that could break out of a CSS font-family / @font-face context.
func (v *wirVerifier) fontFamily(x any, path string) {
	s := v.str(x, path)
	if s == "" || utf8.RuneCountInString(s) > 100 || fontFamilyBadRe.MatchString(s) {
		v.fail(path, "invalid font family name")
	}
}

func (v *wirVerifier) assets(x any) {
	ids := map[string]bool{}
	for i, a := range v.arr(x, "/assets", wirMaxAssets) {
		p := ptr("/assets", i)
		m := v.obj(a, p, []string{"id", "path", "kind"}, "mime", "sha256", "bytes", "width", "height", "alt", "placeholder", "dominant", "durationMs")
		id := v.str(m["id"], p+"/id")
		if !assetIDRe.MatchString(id) || ids[id] {
			v.fail(p+"/id", "invalid or duplicate asset id")
		}
		ids[id] = true
		path := v.str(m["path"], p+"/path")
		if path == "" || strings.HasPrefix(path, "/") || strings.Contains(path, "\\") || urlSchemeRe.MatchString(path) ||
			contains(strings.Split(path, "/"), "..") || strings.ContainsAny(path, "\x00\r\n") {
			v.fail(p+"/path", "asset paths are project-relative")
		}
		v.enum(m["kind"], p+"/kind", wirAssetKinds)
		for _, k := range []string{"mime", "sha256", "alt", "placeholder", "dominant"} {
			if s, ok := m[k]; ok {
				v.str(s, p+"/"+k)
			}
		}
		for _, k := range []string{"bytes", "width", "height", "durationMs"} {
			if n, ok := m[k]; ok {
				v.integer(n, p+"/"+k, 0, 1<<53-1)
			}
		}
	}
}

func (v *wirVerifier) span(x any, path string) {
	a := v.arr(x, path, 3)
	if len(a) != 3 {
		v.fail(path, "a span is [file, line, col]")
	}
	for i, n := range a {
		v.integer(n, ptr(path, i), 0, 1<<31-1)
	}
}

func (v *wirVerifier) typ(x any, path string, depth int) {
	if depth > wirMaxExprDepth {
		v.fail(path, "type nesting too deep")
	}
	m, ok := x.(map[string]any)
	if !ok {
		v.fail(path, "must be a type object")
	}
	t, _ := m["t"].(string)
	switch {
	case wirPrimitiveTypes[t]:
		v.obj(m, path, []string{"t"})
	case t == "list" || t == "map" || t == "optional":
		v.obj(m, path, []string{"t", "of"})
		v.typ(m["of"], path+"/of", depth+1)
	case t == "record":
		v.obj(m, path, []string{"t", "fields"})
		fields, ok := m["fields"].(map[string]any)
		if !ok {
			v.fail(path+"/fields", "must be an object")
		}
		for k, f := range fields {
			v.ident(k, path+"/fields")
			v.typ(f, ptr(path+"/fields", k), depth+1)
		}
	case t == "union":
		v.obj(m, path, []string{"t", "members"})
		for i, mem := range v.arr(m["members"], path+"/members", 256) {
			v.typ(mem, ptr(path+"/members", i), depth+1)
		}
	case t == "literal":
		v.obj(m, path, []string{"t", "value"})
		v.str(m["value"], path+"/value")
	case t == "ref":
		v.obj(m, path, []string{"t", "name"})
		v.qualified(m["name"], path+"/name")
	default:
		v.fail(path+"/t", "unknown type kind %q", t)
	}
}

func (v *wirVerifier) params(x any, path string) map[string]bool {
	names := map[string]bool{}
	for i, p := range v.arr(x, path, 256) {
		pp := ptr(path, i)
		m := v.obj(p, pp, []string{"name", "type"}, "default")
		names[v.ident(m["name"], pp+"/name")] = true
		v.typ(m["type"], pp+"/type", 0)
		if d, ok := m["default"]; ok {
			v.expr(d, pp+"/default", 0)
		}
	}
	return names
}

func (v *wirVerifier) stateVars(x any, path string) {
	for i, s := range v.arr(x, path, 0) {
		p := ptr(path, i)
		m := v.obj(s, p, []string{"name", "type", "init"})
		v.ident(m["name"], p+"/name")
		v.typ(m["type"], p+"/type", 0)
		v.expr(m["init"], p+"/init", 0)
	}
}

func (v *wirVerifier) actions(x any, path string) {
	for i, a := range v.arr(x, path, 0) {
		p := ptr(path, i)
		m := v.obj(a, p, []string{"name", "params", "body"})
		v.ident(m["name"], p+"/name")
		v.params(m["params"], p+"/params")
		v.stmts(m["body"], p+"/body", 0)
	}
}

/* -- render tree ------------------------------------------------------------- */

func (v *wirVerifier) nodes(x any, path string, depth int) {
	for i, n := range v.arr(x, path, 0) {
		v.node(n, ptr(path, i), depth+1)
	}
}

func (v *wirVerifier) node(x any, path string, depth int) {
	if depth > wirMaxNodeDepth {
		v.fail(path, "render tree deeper than %d", wirMaxNodeDepth)
	}
	v.count(path)
	m, ok := x.(map[string]any)
	if !ok {
		v.fail(path, "must be a node object")
	}
	n, _ := m["n"].(string)
	switch n {
	case "el":
		v.obj(m, path, []string{"n", "type", "props"}, "key", "on", "children", "slots", "span")
		typ := v.str(m["type"], path+"/type")
		spec, ok := wirSet.Components[typ]
		if !ok {
			v.fail(path+"/type", "unknown system component %q", typ)
		}
		props, ok := m["props"].(map[string]any)
		if !ok {
			v.fail(path+"/props", "must be an object")
		}
		for k, pv := range props {
			ptype, ok := spec.Props[k]
			if !ok {
				v.fail(ptr(path+"/props", k), "%s has no property %q", typ, k)
			}
			v.propValue(pv, ptr(path+"/props", k), urlTypeRe.MatchString(quotedRe.ReplaceAllString(ptype, "")))
		}
		v.handlers(m["on"], path+"/on", setOf(spec.Events...), typ)
		if c, ok := m["children"]; ok {
			v.nodes(c, path+"/children", depth)
		}
		if s, ok := m["slots"]; ok {
			sm, ok := s.(map[string]any)
			if !ok {
				v.fail(path+"/slots", "must be an object")
			}
			for k, body := range sm {
				if !contains(spec.Slots, k) {
					v.fail(ptr(path+"/slots", k), "%s has no slot %q", typ, k)
				}
				v.nodes(body, ptr(path+"/slots", k), depth)
			}
		}
	case "use":
		v.obj(m, path, []string{"n", "component", "props"}, "key", "on", "slots", "span")
		name := v.qualified(m["component"], path+"/component")
		comp, ok := v.components[name]
		if !ok {
			v.fail(path+"/component", "unknown component %q", name)
		}
		if v.current != "" {
			v.uses[v.current][name] = true
		}
		params := map[string]bool{}
		for _, p := range listOf(comp["params"]) {
			if pm, ok := p.(map[string]any); ok {
				if s, ok := pm["name"].(string); ok {
					params[s] = true
				}
			}
		}
		props, ok := m["props"].(map[string]any)
		if !ok {
			v.fail(path+"/props", "must be an object")
		}
		for k, pv := range props {
			if !params[k] {
				v.fail(ptr(path+"/props", k), "%s has no parameter %q", name, k)
			}
			v.propValue(pv, ptr(path+"/props", k), false)
		}
		events := map[string]bool{}
		for _, e := range listOf(comp["events"]) {
			if em, ok := e.(map[string]any); ok {
				if s, ok := em["name"].(string); ok {
					events[s] = true
				}
			}
		}
		v.handlers(m["on"], path+"/on", events, name)
		if s, ok := m["slots"]; ok {
			sm, ok := s.(map[string]any)
			if !ok {
				v.fail(path+"/slots", "must be an object")
			}
			declared := map[string]bool{}
			for _, s := range listOf(comp["slots"]) {
				if str, ok := s.(string); ok {
					declared[str] = true
				}
			}
			for k, body := range sm {
				if !declared[k] {
					v.fail(ptr(path+"/slots", k), "%s has no slot %q", name, k)
				}
				v.nodes(body, ptr(path+"/slots", k), depth)
			}
		}
	case "text":
		v.obj(m, path, []string{"n", "value"}, "span")
		v.expr(m["value"], path+"/value", 0)
	case "if":
		v.obj(m, path, []string{"n", "branches"}, "else", "span")
		for i, b := range v.arr(m["branches"], path+"/branches", 1024) {
			bp := ptr(path+"/branches", i)
			bm := v.obj(b, bp, []string{"test", "body"})
			v.expr(bm["test"], bp+"/test", 0)
			v.nodes(bm["body"], bp+"/body", depth)
		}
		if e, ok := m["else"]; ok {
			v.nodes(e, path+"/else", depth)
		}
	case "for":
		v.obj(m, path, []string{"n", "each", "as", "body"}, "index", "key", "span")
		v.expr(m["each"], path+"/each", 0)
		v.ident(m["as"], path+"/as")
		if i, ok := m["index"]; ok {
			v.ident(i, path+"/index")
		}
		v.nodes(m["body"], path+"/body", depth)
	case "slot":
		v.obj(m, path, []string{"n", "name"}, "fallback", "span")
		name := v.ident(m["name"], path+"/name")
		if v.current == "" {
			v.fail(path, "slot outlets exist only in component bodies")
		}
		declared := false
		for _, s := range listOf(v.components[v.current]["slots"]) {
			declared = declared || s == name
		}
		if !declared {
			v.fail(path+"/name", "slot %q is not declared by %s", name, v.current)
		}
		if f, ok := m["fallback"]; ok {
			v.nodes(f, path+"/fallback", depth)
		}
	default:
		v.fail(path+"/n", "unknown node kind %q", n)
	}
	if k, ok := m["key"]; ok {
		v.expr(k, path+"/key", 0)
	}
	if s, ok := m["span"]; ok {
		v.span(s, path+"/span")
	}
}

func (v *wirVerifier) handlers(x any, path string, events map[string]bool, owner string) {
	if x == nil {
		return
	}
	on, ok := x.(map[string]any)
	if !ok {
		v.fail(path, "must be an object")
	}
	for ev, body := range on {
		if !events[ev] {
			v.fail(ptr(path, ev), "%s has no event %q", owner, ev)
		}
		v.stmts(body, ptr(path, ev), 0)
	}
}

func (v *wirVerifier) propValue(x any, path string, urlTyped bool) {
	if m, ok := x.(map[string]any); ok && m["k"] == "bind" {
		v.obj(m, path, []string{"k", "target"})
		v.target(m["target"], path+"/target")
		return
	}
	v.expr(x, path, 0)
	if urlTyped {
		// A literal reaching a url-typed prop must satisfy the URL policy whatever its literal type.
		if m, ok := x.(map[string]any); ok && m["k"] == "lit" {
			if s, ok := m["v"].(string); ok {
				v.urlLiteral(s, path+"/v")
			}
		}
	}
}

// urlLiteral applies the language URL allow-list (language.md §12.3, runtime.md R-7.4) to a literal.
func (v *wirVerifier) urlLiteral(s, path string) {
	if len(s) > maxWIRURLLength {
		v.fail(path, "URL longer than %d characters", maxWIRURLLength)
	}
	for _, r := range s {
		if r < 0x21 || r == 0x7f || (r >= 0x80 && r <= 0x9f) || r == 0x200b || r == 0xfeff || (r >= 0x202a && r <= 0x202e) || (r >= 0x2066 && r <= 0x2069) {
			v.fail(path, "URL contains whitespace, control or invisible characters")
		}
	}
	mm := urlSchemeRe.FindStringSubmatch(s)
	if mm == nil || !wirURLSchemes[strings.ToLower(mm[1])] {
		v.fail(path, "URL scheme not allowed (https, http, mailto, tel, webster)")
	}
	scheme := strings.ToLower(mm[1])
	if scheme == "http" || scheme == "https" {
		rest := strings.TrimLeft(s[len(mm[0]):], "/\\")
		if end := strings.IndexAny(rest, "/\\?#"); end >= 0 {
			rest = rest[:end]
		}
		if strings.Contains(rest, "@") {
			v.fail(path, "URL with userinfo")
		}
	}
}

/* -- expressions and statements ----------------------------------------------- */

func (v *wirVerifier) expr(x any, path string, depth int) {
	if depth > wirMaxExprDepth {
		v.fail(path, "expression deeper than %d", wirMaxExprDepth)
	}
	v.count(path)
	m, ok := x.(map[string]any)
	if !ok {
		v.fail(path, "must be an expression object")
	}
	k, _ := m["k"].(string)
	d := depth + 1
	switch k {
	case "lit":
		v.literal(m, path)
	case "var":
		v.obj(m, path, []string{"k", "scope", "name"})
		v.enum(m["scope"], path+"/scope", wirScopes)
		v.qualified(m["name"], path+"/name")
	case "event", "result", "viewer", "siteinfo":
		v.obj(m, path, []string{"k"})
	case "tok":
		v.obj(m, path, []string{"k", "cat", "name"})
		v.enum(m["cat"], path+"/cat", wirTokenCats)
		v.str(m["name"], path+"/name")
	case "asset":
		v.obj(m, path, []string{"k", "id"})
		v.str(m["id"], path+"/id")
	case "get":
		gm := v.obj(m, path, []string{"k", "obj", "key"}, "opt")
		v.expr(gm["obj"], path+"/obj", d)
		v.str(gm["key"], path+"/key")
		if o, ok := gm["opt"]; ok {
			v.boolean(o, path+"/opt")
		}
	case "idx":
		v.obj(m, path, []string{"k", "obj", "index"})
		v.expr(m["obj"], path+"/obj", d)
		v.expr(m["index"], path+"/index", d)
	case "un":
		v.obj(m, path, []string{"k", "op", "x"})
		v.enum(m["op"], path+"/op", setOf("!", "neg"))
		v.expr(m["x"], path+"/x", d)
	case "bin":
		v.obj(m, path, []string{"k", "op", "l", "r"})
		v.enum(m["op"], path+"/op", wirBinaryOps)
		v.expr(m["l"], path+"/l", d)
		v.expr(m["r"], path+"/r", d)
	case "cond":
		v.obj(m, path, []string{"k", "test", "then", "else"})
		v.expr(m["test"], path+"/test", d)
		v.expr(m["then"], path+"/then", d)
		v.expr(m["else"], path+"/else", d)
	case "list":
		v.obj(m, path, []string{"k", "items"})
		for i, it := range v.arr(m["items"], path+"/items", 0) {
			v.expr(it, ptr(path+"/items", i), d)
		}
	case "rec":
		v.obj(m, path, []string{"k", "fields"})
		fields, ok := m["fields"].(map[string]any)
		if !ok {
			v.fail(path+"/fields", "must be an object")
		}
		for fk, fv := range fields {
			v.checkString(fk, path+"/fields")
			v.expr(fv, ptr(path+"/fields", fk), d)
		}
	case "str":
		v.obj(m, path, []string{"k", "parts"})
		for i, part := range v.arr(m["parts"], path+"/parts", 0) {
			if s, ok := part.(string); ok {
				v.checkString(s, ptr(path+"/parts", i))
				continue
			}
			v.expr(part, ptr(path+"/parts", i), d)
		}
	case "call":
		v.obj(m, path, []string{"k", "fn", "args"})
		fn := v.str(m["fn"], path+"/fn")
		ar, ok := wirSet.Builtins[fn]
		if !ok {
			v.fail(path+"/fn", "unknown builtin %q", fn)
		}
		args := v.arr(m["args"], path+"/args", 0)
		if len(args) < ar[0] || len(args) > ar[1] {
			v.fail(path+"/args", "%s takes %d..%d arguments", fn, ar[0], ar[1])
		}
		for i, a := range args {
			v.expr(a, ptr(path+"/args", i), d)
		}
	default:
		v.fail(path+"/k", "unknown expression kind %q", k)
	}
}

func (v *wirVerifier) literal(m map[string]any, path string) {
	t, _ := m["t"].(string)
	if t == "length" {
		v.obj(m, path, []string{"k", "t", "v", "unit"})
		v.enum(m["unit"], path+"/unit", wirLengthUnits)
	} else {
		v.obj(m, path, []string{"k", "t", "v"})
	}
	val := m["v"]
	switch t {
	case "none":
		if val != nil {
			v.fail(path+"/v", "must be null")
		}
	case "bool":
		v.boolean(val, path+"/v")
	case "int", "duration":
		v.integer(val, path+"/v", -(1<<53 - 1), 1<<53-1)
	case "float", "angle", "length":
		v.number(val, path+"/v")
	case "string", "enum":
		v.str(val, path+"/v")
	case "color":
		s := v.str(val, path+"/v")
		if !colorHexRe.MatchString(s) {
			v.fail(path+"/v", "colors are #RRGGBBAA")
		}
	case "url":
		v.urlLiteral(v.str(val, path+"/v"), path+"/v")
	default:
		v.fail(path+"/t", "unknown literal type %q", t)
	}
}

var (
	colorHexRe = regexp.MustCompile(`^#[0-9A-F]{8}$`)
	// A registry prop type mentions the primitive `url` (not a quoted literal such as "url" in an enum).
	quotedRe  = regexp.MustCompile(`"[^"]*"`)
	urlTypeRe = regexp.MustCompile(`\burl\b`)
)

func (v *wirVerifier) target(x any, path string) {
	m := v.obj(x, path, []string{"scope", "name"}, "path")
	v.enum(m["scope"], path+"/scope", wirTargetScopes)
	v.ident(m["name"], path+"/name")
	if p, ok := m["path"]; ok {
		for i, seg := range v.arr(p, path+"/path", 64) {
			sp := ptr(path+"/path", i)
			sm, ok := seg.(map[string]any)
			if !ok {
				v.fail(sp, "must be an object")
			}
			if _, ok := sm["key"]; ok {
				v.obj(sm, sp, []string{"key"})
				v.str(sm["key"], sp+"/key")
			} else {
				v.obj(sm, sp, []string{"index"})
				v.expr(sm["index"], sp+"/index", 0)
			}
		}
	}
}

func (v *wirVerifier) stmts(x any, path string, depth int) {
	if depth > wirMaxNodeDepth {
		v.fail(path, "statements nested deeper than %d", wirMaxNodeDepth)
	}
	for i, s := range v.arr(x, path, 0) {
		v.stmt(s, ptr(path, i), depth)
	}
}

func (v *wirVerifier) stmt(x any, path string, depth int) {
	v.count(path)
	m, ok := x.(map[string]any)
	if !ok {
		v.fail(path, "must be a statement object")
	}
	s, _ := m["s"].(string)
	switch s {
	case "set", "append":
		v.obj(m, path, []string{"s", "target", "value"})
		v.target(m["target"], path+"/target")
		v.expr(m["value"], path+"/value", 0)
	case "toggle":
		v.obj(m, path, []string{"s", "target"})
		v.target(m["target"], path+"/target")
	case "remove":
		_, hasV := m["value"]
		_, hasAt := m["at"]
		if hasV == hasAt {
			v.fail(path, "remove takes exactly one of value and at")
		}
		v.obj(m, path, []string{"s", "target"}, "value", "at")
		v.target(m["target"], path+"/target")
		if hasV {
			v.expr(m["value"], path+"/value", 0)
		} else {
			v.expr(m["at"], path+"/at", 0)
		}
	case "navigate":
		to := v.enum(m["to"], path+"/to", wirNavigateTo)
		if to == "page" {
			v.obj(m, path, []string{"s", "to", "page"})
			v.ident(m["page"], path+"/page")
		} else {
			v.obj(m, path, []string{"s", "to"})
		}
	case "open":
		v.obj(m, path, []string{"s", "url"})
		v.expr(m["url"], path+"/url", 0)
		v.literalURL(m["url"], path+"/url")
	case "share":
		target := v.enum(m["target"], path+"/target", wirShareTargets)
		if target == "url" {
			v.obj(m, path, []string{"s", "target", "url"})
			v.expr(m["url"], path+"/url", 0)
			v.literalURL(m["url"], path+"/url")
		} else {
			v.obj(m, path, []string{"s", "target"})
		}
	case "copy":
		v.obj(m, path, []string{"s", "value"})
		v.expr(m["value"], path+"/value", 0)
	case "toast":
		v.obj(m, path, []string{"s", "message"}, "tone")
		v.expr(m["message"], path+"/message", 0)
		if t, ok := m["tone"]; ok {
			v.enum(t, path+"/tone", wirToastTones)
		}
	case "emit":
		v.obj(m, path, []string{"s", "event", "payload"})
		ev := v.ident(m["event"], path+"/event")
		if v.current == "" {
			v.fail(path, "emit exists only in components")
		}
		declared := false
		for _, e := range listOf(v.components[v.current]["events"]) {
			if em, ok := e.(map[string]any); ok && em["name"] == ev {
				declared = true
			}
		}
		if !declared {
			v.fail(path+"/event", "event %q is not declared by %s", ev, v.current)
		}
		pl, ok := m["payload"].(map[string]any)
		if !ok {
			v.fail(path+"/payload", "must be an object")
		}
		for k, e := range pl {
			v.ident(k, path+"/payload")
			v.expr(e, ptr(path+"/payload", k), 0)
		}
	case "call":
		v.obj(m, path, []string{"s", "scope", "action", "args"})
		v.enum(m["scope"], path+"/scope", wirTargetScopes)
		v.ident(m["action"], path+"/action")
		for i, a := range v.arr(m["args"], path+"/args", 256) {
			v.expr(a, ptr(path+"/args", i), 0)
		}
	case "invoke":
		v.obj(m, path, []string{"s", "action", "args"})
		a := v.str(m["action"], path+"/action")
		if !wirPlatformActions[a] {
			v.fail(path+"/action", "%q is not a platform action", a)
		}
		args, ok := m["args"].(map[string]any)
		if !ok {
			v.fail(path+"/args", "must be an object")
		}
		for k, e := range args {
			v.ident(k, path+"/args")
			v.expr(e, ptr(path+"/args", k), 0)
		}
	case "if":
		v.obj(m, path, []string{"s", "branches"}, "else")
		for i, b := range v.arr(m["branches"], path+"/branches", 1024) {
			bp := ptr(path+"/branches", i)
			bm := v.obj(b, bp, []string{"test", "body"})
			v.expr(bm["test"], bp+"/test", 0)
			v.stmts(bm["body"], bp+"/body", depth+1)
		}
		if e, ok := m["else"]; ok {
			v.stmts(e, path+"/else", depth+1)
		}
	default:
		v.fail(path+"/s", "unknown statement kind %q", s)
	}
}

// literalURL checks a constant URL operand of open / share url.
func (v *wirVerifier) literalURL(x any, path string) {
	if m, ok := x.(map[string]any); ok && m["k"] == "lit" {
		if s, ok := m["v"].(string); ok {
			v.urlLiteral(s, path+"/v")
		}
	}
}

// acyclic rejects recursive component uses (W-6): the runtime would expand them without bound.
func (v *wirVerifier) acyclic() {
	const (
		white = iota
		grey
		black
	)
	color := map[string]int{}
	var visit func(n string, trail []string)
	visit = func(n string, trail []string) {
		switch color[n] {
		case grey:
			v.fail(ptr("/components", n), "recursive component use (%s)", strings.Join(append(trail, n), " → "))
		case black:
			return
		}
		color[n] = grey
		for m := range v.uses[n] {
			visit(m, append(trail, n))
		}
		color[n] = black
	}
	for n := range v.components {
		visit(n, nil)
	}
}
