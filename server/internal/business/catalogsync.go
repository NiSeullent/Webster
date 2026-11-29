package business

import (
	"regexp"
	"strconv"
	"strings"
)

// Catalog sync, Go side (the seeder): writes products and services with their real ids into a site's marked data-slot
// fill. Same format as packages/templates/src/sync.ts; both are checked against
// packages/templates/test/fixtures/catalog-block.wview.

// CatalogProduct is one product literal of a `fill products = […]` block.
type CatalogProduct struct {
	ID          string
	Title       string
	Price       int64
	Currency    string
	CompareAt   *int64
	Badge       string
	Description string
	SoldOut     bool
}

// CatalogService is one service literal of a `fill services = […]` block.
type CatalogService struct {
	ID          string
	Title       string
	Minutes     int
	Price       *int64
	Currency    string
	Description string
}

var (
	spaces  = regexp.MustCompile(`\s+`)
	titleRe = regexp.MustCompile(`(?m)^\s*title:\s*"((?:[^"\\]|\\.)*)"\s*$`)
)

// WVString renders s as a Webster View string literal (single line, escaped per language.md L-21, ≤ max code points).
func WVString(s string, max int) string {
	r := []rune(strings.TrimSpace(spaces.ReplaceAllString(s, " ")))
	if len(r) > max {
		r = r[:max]
	}
	var b strings.Builder
	b.WriteByte('"')
	for _, c := range r {
		if c == '\\' || c == '"' || c == '{' || c == '}' {
			b.WriteByte('\\')
		}
		b.WriteRune(c)
	}
	b.WriteByte('"')
	return b.String()
}

type field struct{ k, v string }

func record(fs []field) string {
	parts := make([]string, 0, len(fs))
	for _, f := range fs {
		parts = append(parts, f.k+": "+f.v)
	}
	return "{ " + strings.Join(parts, ", ") + " }"
}

func cur(c string) string {
	if c == "" {
		c = "KRW"
	}
	return WVString(c, 3)
}

func productLiteral(p CatalogProduct) string {
	fs := []field{{"id", WVString(p.ID, 40)}, {"title", WVString(p.Title, 120)}, {"price", strconv.FormatInt(max(0, p.Price), 10)},
		{"currency", cur(p.Currency)}}
	if p.CompareAt != nil {
		fs = append(fs, field{"compareAt", strconv.FormatInt(max(0, *p.CompareAt), 10)})
	}
	if p.Badge != "" {
		fs = append(fs, field{"badge", WVString(p.Badge, 40)})
	}
	if p.Description != "" {
		fs = append(fs, field{"description", WVString(p.Description, 200)})
	}
	if p.SoldOut {
		fs = append(fs, field{"soldOut", "true"})
	}
	return record(fs)
}

func serviceLiteral(s CatalogService) string {
	fs := []field{{"id", WVString(s.ID, 40)}, {"title", WVString(s.Title, 120)}, {"minutes", strconv.Itoa(max(0, s.Minutes))}}
	if s.Price != nil {
		fs = append(fs, field{"price", strconv.FormatInt(max(0, *s.Price), 10)})
	}
	fs = append(fs, field{"currency", cur(s.Currency)})
	if s.Description != "" {
		fs = append(fs, field{"description", WVString(s.Description, 200)})
	}
	return record(fs)
}

func block(slot string, lits []string) string {
	body := "fill " + slot + " = []"
	if len(lits) > 0 {
		body = "fill " + slot + " = [\n  " + strings.Join(lits, ",\n  ") + ",\n]"
	}
	return "// webster:catalog " + slot + " — generated from your business catalog; edits inside this block are replaced on sync.\n" +
		body + "\n\n// webster:end " + slot
}

// ProductsBlock is the marked `fill products = […]` block.
func ProductsBlock(list []CatalogProduct) string {
	lits := make([]string, 0, len(list))
	for _, p := range list {
		lits = append(lits, productLiteral(p))
	}
	return block("products", lits)
}

// ServicesBlock is the marked `fill services = […]` block.
func ServicesBlock(list []CatalogService) string {
	lits := make([]string, 0, len(list))
	for _, s := range list {
		lits = append(lits, serviceLiteral(s))
	}
	return block("services", lits)
}

func blockRe(slot string) *regexp.Regexp {
	return regexp.MustCompile(`(?ms)^// webster:catalog ` + slot + `\b[^\n]*\n.*?^// webster:end ` + slot + `[^\n]*$`)
}

// HasCatalogBlock reports whether source has a marked block for slot ("products" or "services").
func HasCatalogBlock(source, slot string) bool { return blockRe(slot).MatchString(source) }

// SyncCatalogBlock replaces the marked block of slot with blk, or appends it when the source has none.
func SyncCatalogBlock(source, slot, blk string) string {
	re := blockRe(slot)
	if loc := re.FindStringIndex(source); loc != nil {
		return source[:loc[0]] + blk + source[loc[1]:]
	}
	return strings.TrimRight(source, " \t\r\n") + "\n\n" + blk + "\n"
}
