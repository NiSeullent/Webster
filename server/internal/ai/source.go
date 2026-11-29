package ai

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"
)

// A minimal, comment- and string-aware scanner of Webster View source (language.md §2). The server has no parser
// (the compiler is TypeScript and runs in the sandbox); the built-in `local` provider only needs to find top-level
// `page` / `site` blocks, element extents and matching braces. Every result is re-validated by the sandboxed
// compiler, so a wrong guess here can only produce a rejected attempt, never an unchecked change.

type span struct{ start, end int } // byte offsets [start, end)

// skipString returns the offset after a string literal starting at i (src[i] == '"'), honouring escapes and
// `{expr}` interpolations (which may contain nested strings).
func skipString(src string, i int) int {
	i++
	for i < len(src) {
		switch src[i] {
		case '\\':
			i += 2
		case '"':
			return i + 1
		case '{':
			i = skipBalanced(src, i, '{', '}')
		case '\n':
			return i // unterminated: stop at the line end
		default:
			i++
		}
	}
	return i
}

// skipComment returns the offset after a comment starting at i, or i when there is none.
func skipComment(src string, i int) int {
	if strings.HasPrefix(src[i:], "//") {
		if j := strings.IndexByte(src[i:], '\n'); j >= 0 {
			return i + j
		}
		return len(src)
	}
	if strings.HasPrefix(src[i:], "/*") {
		if j := strings.Index(src[i+2:], "*/"); j >= 0 {
			return i + 2 + j + 2
		}
		return len(src)
	}
	return i
}

// skipBalanced returns the offset after the delimiter matching src[i] (== open).
func skipBalanced(src string, i int, open, close byte) int {
	depth := 0
	for i < len(src) {
		c := src[i]
		if c == '"' {
			i = skipString(src, i)
			continue
		}
		if c == '/' {
			if j := skipComment(src, i); j != i {
				i = j
				continue
			}
		}
		if c == open {
			depth++
		} else if c == close {
			depth--
			if depth == 0 {
				return i + 1
			}
		}
		i++
	}
	return len(src)
}

func isIdentStart(c byte) bool { return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') }
func isIdentByte(c byte) bool  { return isIdentStart(c) || (c >= '0' && c <= '9') }

// topLevel is a top-level declaration found by scanDecls.
type topLevel struct {
	keyword string // page | site | component | state | const | type | action | import | webster | other
	name    string // page id / component name
	title   string // page title (constant string), if any
	full    span   // from the keyword to the closing brace (or the line end)
	body    span   // inside the braces (after `{`, before `}`); zero for brace-less declarations
}

// scanDecls lists the top-level declarations of a .wview file.
func scanDecls(src string) []topLevel {
	var out []topLevel
	i := 0
	for i < len(src) {
		c := src[i]
		switch {
		case c == '"':
			i = skipString(src, i)
			continue
		case c == '/' && skipComment(src, i) != i:
			i = skipComment(src, i)
			continue
		case c == '{':
			i = skipBalanced(src, i, '{', '}')
			continue
		case c == '(':
			i = skipBalanced(src, i, '(', ')')
			continue
		case isIdentStart(c) && (i == 0 || !isIdentByte(src[i-1])):
			j := i
			for j < len(src) && isIdentByte(src[j]) {
				j++
			}
			word := src[i:j]
			d := topLevel{keyword: word, full: span{i, j}}
			switch word {
			case "page", "site", "component", "state", "action", "design", "template":
				k := j
				// name
				for k < len(src) && (src[k] == ' ' || src[k] == '\t') {
					k++
				}
				if word == "page" || word == "component" || word == "action" {
					n := k
					for n < len(src) && isIdentByte(src[n]) {
						n++
					}
					d.name = src[k:n]
					k = n
				}
				// optional title string and option list, then the body
				for k < len(src) && src[k] != '{' && src[k] != '\n' {
					switch src[k] {
					case '"':
						e := skipString(src, k)
						if word == "page" && d.title == "" {
							d.title = unquote(src[k:e])
						}
						k = e
					case '(':
						k = skipBalanced(src, k, '(', ')')
					default:
						k++
					}
				}
				if k < len(src) && src[k] == '{' {
					e := skipBalanced(src, k, '{', '}')
					d.body = span{k + 1, e - 1}
					d.full.end = e
				}
				out = append(out, d)
				i = d.full.end
				continue
			default:
				i = j
				continue
			}
		}
		i++
	}
	return out
}

func unquote(lit string) string {
	if len(lit) < 2 {
		return ""
	}
	inner := lit[1 : len(lit)-1]
	if strings.ContainsAny(inner, "\\{") {
		inner = strings.NewReplacer(`\"`, `"`, `\\`, `\`, `\{`, `{`, `\}`, `}`, `\n`, "\n").Replace(inner)
	}
	return inner
}

func pagesOf(src string) []topLevel {
	var ps []topLevel
	for _, d := range scanDecls(src) {
		if d.keyword == "page" && d.body.end > d.body.start {
			ps = append(ps, d)
		}
	}
	return ps
}

// elementAt returns the extent of the element starting at offset i (an uppercase identifier, optional `(...)` and
// optional `{...}` on the same line).
func elementAt(src string, i int) span {
	j := i
	for j < len(src) && isIdentByte(src[j]) {
		j++
	}
	k := j
	if k < len(src) && src[k] == '(' {
		k = skipBalanced(src, k, '(', ')')
	}
	m := k
	for m < len(src) && (src[m] == ' ' || src[m] == '\t') {
		m++
	}
	if m < len(src) && src[m] == '{' {
		k = skipBalanced(src, m, '{', '}')
	}
	return span{i, k}
}

// elementsIn lists the elements named `name` inside [r.start, r.end) whose name starts a line (canonical layout).
func elementsIn(src string, r span, names map[string]bool) []span {
	var out []span
	i := r.start
	for i < r.end {
		c := src[i]
		if c == '"' {
			i = skipString(src, i)
			continue
		}
		if c == '/' && skipComment(src, i) != i {
			i = skipComment(src, i)
			continue
		}
		if c >= 'A' && c <= 'Z' && (i == 0 || !isIdentByte(src[i-1])) && lineStartsAt(src, i) {
			j := i
			for j < len(src) && isIdentByte(src[j]) {
				j++
			}
			if names[src[i:j]] {
				e := elementAt(src, i)
				out = append(out, e)
				i = e.end
				continue
			}
		}
		i++
	}
	return out
}

func lineStartsAt(src string, i int) bool {
	for k := i - 1; k >= 0; k-- {
		switch src[k] {
		case ' ', '\t':
			continue
		case '\n':
			return true
		default:
			return false
		}
	}
	return true
}

// removeSpans deletes the spans (and the rest of their lines when only whitespace remains).
func removeSpans(src string, spans []span) string {
	var b strings.Builder
	last := 0
	for _, s := range spans {
		start := s.start
		for start > 0 && (src[start-1] == ' ' || src[start-1] == '\t') {
			start--
		}
		end := s.end
		if end < len(src) && src[end] == '\n' && (start == 0 || src[start-1] == '\n') {
			end++
		}
		// drop own-line leading comments attached to the element
		for {
			ls := prevLineStart(src, start)
			if ls < 0 || ls < last {
				break
			}
			line := strings.TrimSpace(src[ls:start])
			if !strings.HasPrefix(line, "//") {
				break
			}
			start = ls
		}
		if start < last {
			continue
		}
		b.WriteString(src[last:start])
		last = end
	}
	b.WriteString(src[last:])
	return b.String()
}

// prevLineStart returns the start of the line before the one starting at i (i must be a line start), or -1.
func prevLineStart(src string, i int) int {
	if i <= 0 || src[i-1] != '\n' {
		return -1
	}
	j := strings.LastIndexByte(src[:i-1], '\n')
	return j + 1
}

// indentOf returns the indentation of the line containing offset i.
func indentOf(src string, i int) string {
	ls := strings.LastIndexByte(src[:i], '\n') + 1
	j := ls
	for j < len(src) && (src[j] == ' ' || src[j] == '\t') {
		j++
	}
	return src[ls:j]
}

// insertBeforeClose inserts block (lines without indentation) before the closing brace of body, indented one level
// deeper than the brace.
func insertBeforeClose(src string, body span, block string) string {
	closeAt := body.end // position of `}`
	ind := indentOf(src, closeAt)
	var lines []string
	for _, l := range strings.Split(strings.TrimRight(block, "\n"), "\n") {
		if l == "" {
			lines = append(lines, "")
		} else {
			lines = append(lines, ind+"  "+l)
		}
	}
	head := strings.TrimRight(src[:closeAt], " \t")
	if !strings.HasSuffix(head, "\n") {
		head += "\n"
	}
	return head + strings.Join(lines, "\n") + "\n" + ind + src[closeAt:]
}

// wvString renders s as a Webster View string literal (language.md §2.5.4): escapes, literal braces, no raw line
// breaks, and \u{…} for control and bidi characters (WV1012/WV1013).
func wvString(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch {
		case r == '"':
			b.WriteString(`\"`)
		case r == '\\':
			b.WriteString(`\\`)
		case r == '{':
			b.WriteString(`\{`)
		case r == '}':
			b.WriteString(`\}`)
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\t':
			b.WriteString(`\t`)
		case r == '\r':
		case r == utf8.RuneError:
		case unicode.IsControl(r) || (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069) || r == 0x2028 || r == 0x2029 || r == 0xFEFF:
			fmt.Fprintf(&b, `\u{%X}`, r)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

// siteMember returns the span of the value of `key:` inside the site block, if present.
func siteMember(src string, key string) (span, bool) {
	for _, d := range scanDecls(src) {
		if d.keyword != "site" || d.body.end <= d.body.start {
			continue
		}
		body := src[d.body.start:d.body.end]
		off := 0
		for _, line := range strings.SplitAfter(body, "\n") {
			t := strings.TrimLeft(line, " \t")
			if strings.HasPrefix(t, key+":") {
				vs := d.body.start + off + (len(line) - len(t)) + len(key) + 1
				for vs < len(src) && src[vs] == ' ' {
					vs++
				}
				ve := vs
				if ve < len(src) && src[ve] == '"' {
					ve = skipString(src, ve)
				} else {
					for ve < len(src) && src[ve] != '\n' && src[ve] != ',' && src[ve] != '}' {
						ve++
					}
				}
				return span{vs, ve}, true
			}
			off += len(line)
		}
	}
	return span{}, false
}

func replaceSpan(src string, s span, with string) string { return src[:s.start] + with + src[s.end:] }
