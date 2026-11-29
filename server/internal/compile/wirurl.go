package compile

import (
	"strings"
	"sync"
)

// Constant URLs inside expressions (A10 S3-18, ADR-0833 addendum). VerifyWIR used to apply the URL policy only to a
// bare `lit` in a url position, so a compromised compiler could ship `javascript:` / `data:` URLs as
// `{k:"str",parts:["javascript:…"]}`, inside a `cond`, through `url("…")` or in the `url` field of a SocialLinks
// record. The runtime re-checks every URL it uses (that stays the authoritative check for values only known at run
// time); the Go verifier now rejects every URL whose scheme (and authority up to the first `/`) is fixed by
// constants: it folds `str` parts, follows both branches of `cond`, `url(…)` and `if_none(…)`, and walks list/record
// literals along the registry type of the prop (`list<{ kind: string, url: url, … }>`).

// urlShape says where url values sit inside a registry prop type.
type urlShape struct {
	scalar bool
	elem   *urlShape            // list<…>
	fields map[string]*urlShape // { name: type, … }
}

var scalarURL = &urlShape{scalar: true}

var urlShapeCache sync.Map // registry type string → *urlShape (nil: no url inside)

// urlShapeOf parses a registry prop type such as `url?` or `list<{ kind: string, url: url, label: string? }>`.
func urlShapeOf(typ string) *urlShape {
	if v, ok := urlShapeCache.Load(typ); ok {
		return v.(*urlShape)
	}
	p := &typeParser{s: typ}
	sh := p.union()
	if sh != nil && !sh.scalar && sh.elem == nil && len(sh.fields) == 0 {
		sh = nil
	}
	urlShapeCache.Store(typ, sh)
	return sh
}

type typeParser struct {
	s string
	i int
}

func (p *typeParser) ws() {
	for p.i < len(p.s) && (p.s[p.i] == ' ' || p.s[p.i] == '\t' || p.s[p.i] == '\n') {
		p.i++
	}
}

func (p *typeParser) eat(c byte) bool {
	p.ws()
	if p.i < len(p.s) && p.s[p.i] == c {
		p.i++
		return true
	}
	return false
}

// union = single { "|" single }, each optionally followed by "?".
func (p *typeParser) union() *urlShape {
	out := &urlShape{}
	for guard := 0; guard < 64; guard++ {
		merge(out, p.single())
		p.eat('?')
		if !p.eat('|') {
			break
		}
	}
	return out
}

func merge(dst, src *urlShape) {
	if src == nil {
		return
	}
	dst.scalar = dst.scalar || src.scalar
	if src.elem != nil {
		if dst.elem == nil {
			dst.elem = &urlShape{}
		}
		merge(dst.elem, src.elem)
	}
	for k, f := range src.fields {
		if dst.fields == nil {
			dst.fields = map[string]*urlShape{}
		}
		if dst.fields[k] == nil {
			dst.fields[k] = &urlShape{}
		}
		merge(dst.fields[k], f)
	}
}

func (p *typeParser) single() *urlShape {
	p.ws()
	if p.i >= len(p.s) {
		return nil
	}
	switch c := p.s[p.i]; {
	case c == '"':
		if end := strings.IndexByte(p.s[p.i+1:], '"'); end >= 0 {
			p.i += end + 2
		} else {
			p.i = len(p.s)
		}
		return nil
	case c == '{':
		p.i++
		sh := &urlShape{fields: map[string]*urlShape{}}
		for guard := 0; guard < 256 && !p.eat('}') && p.i < len(p.s); guard++ {
			p.ws()
			start := p.i
			for p.i < len(p.s) && isIdentByte(p.s[p.i]) {
				p.i++
			}
			name := p.s[start:p.i]
			p.eat('?')
			if !p.eat(':') {
				p.i = len(p.s)
				break
			}
			f := p.union()
			if f.scalar || f.elem != nil || len(f.fields) > 0 {
				sh.fields[name] = f
			}
			p.eat(',')
		}
		return sh
	default:
		start := p.i
		for p.i < len(p.s) && isIdentByte(p.s[p.i]) {
			p.i++
		}
		name := p.s[start:p.i]
		if name == "" {
			p.i = len(p.s) // unknown syntax: stop
			return nil
		}
		if p.eat('<') {
			inner := p.union()
			p.eat('>')
			if name == "list" {
				return &urlShape{elem: inner}
			}
			return nil // map<…> keys are not URLs; their values are not walked
		}
		if name == "url" {
			return scalarURL
		}
		return nil
	}
}

func isIdentByte(c byte) bool {
	return c == '_' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

// urlValue applies the URL policy to every constant URL x can evaluate to in a position of shape sh.
func (v *wirVerifier) urlValue(x any, path string, sh *urlShape, depth int) {
	m, ok := x.(map[string]any)
	if !ok || sh == nil || depth > wirMaxExprDepth {
		return
	}
	switch m["k"] {
	case "cond":
		v.urlValue(m["then"], path+"/then", sh, depth+1)
		v.urlValue(m["else"], path+"/else", sh, depth+1)
		return
	case "call":
		args := listOf(m["args"])
		switch m["fn"] {
		case "url":
			if len(args) > 0 {
				v.urlValue(args[0], path+"/args/0", sh, depth+1)
			}
		case "if_none":
			for i, a := range args {
				v.urlValue(a, ptr(path+"/args", i), sh, depth+1)
			}
		}
		return
	}
	if sh.scalar {
		v.urlConst(m, path)
	}
	if sh.elem != nil && m["k"] == "list" {
		for i, it := range listOf(m["items"]) {
			v.urlValue(it, ptr(path+"/items", i), sh.elem, depth+1)
		}
	}
	if len(sh.fields) > 0 && m["k"] == "rec" {
		fields, _ := m["fields"].(map[string]any)
		for name, fsh := range sh.fields {
			if fv, ok := fields[name]; ok {
				v.urlValue(fv, ptr(path+"/fields", name), fsh, depth+1)
			}
		}
	}
}

// urlConst checks a scalar url expression whose leading part is constant.
func (v *wirVerifier) urlConst(m map[string]any, path string) {
	prefix, complete := constPrefix(m, 0)
	switch {
	case complete:
		v.urlLiteral(prefix, path)
	case urlSchemeRe.MatchString(prefix):
		// The scheme (and, up to the first `/`, the authority) is fixed: `"javascript:" + x`, `"https://a@" + x`.
		v.urlLiteral(prefix, path)
	}
}

// constPrefix returns the constant leading text of a string expression and whether the whole value is constant.
func constPrefix(m map[string]any, depth int) (string, bool) {
	if depth > wirMaxExprDepth {
		return "", false
	}
	switch m["k"] {
	case "lit":
		s, ok := m["v"].(string)
		return s, ok
	case "str":
		var b strings.Builder
		for _, part := range listOf(m["parts"]) {
			if s, ok := part.(string); ok {
				b.WriteString(s)
				continue
			}
			pm, ok := part.(map[string]any)
			if !ok {
				return b.String(), false
			}
			s, complete := constPrefix(pm, depth+1)
			b.WriteString(s)
			if !complete {
				return b.String(), false
			}
			if b.Len() > maxWIRURLLength+1 {
				return b.String(), true // already too long for a URL; urlLiteral reports it
			}
		}
		return b.String(), true
	}
	return "", false
}
