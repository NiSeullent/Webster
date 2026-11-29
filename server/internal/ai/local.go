package ai

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
)

// LocalProvider is the built-in, deterministic AI Mode provider (ADR-0653). It is NOT a language model: it
// recognises a fixed set of request patterns (English and Korean) and produces Webster View source from templates
// and rules. Same input → same output, no network, no key. It is the default provider and the one the tests and
// the E2E run use. Unrecognised requests are answered with an explanation instead of a guess.
type LocalProvider struct{}

func (LocalProvider) Name() string  { return "local" }
func (LocalProvider) Model() string { return "" }
func (LocalProvider) IsLLM() bool   { return false }
func (LocalProvider) Label() string {
	return "Built-in assistant (rule-based templates, not an LLM): create a site about …, add a product/contact/gallery section, make page N more minimal, use the <theme> design, rename the site to …"
}

// ErrNotUnderstood is returned by the local provider for requests outside its rule set.
type ErrNotUnderstood struct{ Hint string }

func (e ErrNotUnderstood) Error() string { return e.Hint }

var themes = []struct {
	id, design string
	words      []string
}{
	{"sunset", "Sunset", []string{"warm", "sunset", "food", "travel", "따뜻"}},
	{"ink", "Ink", []string{"editorial", "essay", "blog", "writing", "magazine", "글"}},
	{"neon", "Neon", []string{"dark", "neon", "music", "night", "party", "game", "gaming", "club", "어두운", "다크", "음악"}},
	{"forest", "Forest", []string{"forest", "nature", "green", "garden", "yoga", "wellness", "숲", "자연"}},
	{"paper", "Paper", []string{"minimal", "paper", "simple", "clean", "design", "미니멀", "심플"}},
	{"pop", "Pop", []string{"bold", "pop", "fun", "colorful", "launch", "campaign", "화려"}},
	{"corporate", "Corporate", []string{"business", "corporate", "company", "consulting", "office", "law", "회사", "기업"}},
	{"pastel", "Pastel", []string{"pastel", "cute", "diary", "story", "fan", "귀여"}},
	{"noir", "Noir", []string{"noir", "film", "photo", "photography", "fashion", "cinema", "사진", "영화"}},
	{"ocean", "Ocean", []string{"ocean", "sea", "surf", "beach", "cafe", "coffee", "카페", "바다", "커피"}},
}

func themeFor(text string) (id, design string) {
	t := strings.ToLower(text)
	for _, th := range themes {
		if strings.Contains(t, th.id) {
			return th.id, th.design
		}
	}
	for _, th := range themes {
		for _, w := range th.words {
			if strings.Contains(t, w) {
				return th.id, th.design
			}
		}
	}
	return "sunset", "Sunset"
}

func kindFor(text string) string {
	t := strings.ToLower(text)
	switch {
	case containsAny(t, "portfolio", "projects", "work", "포트폴리오", "작품"):
		return "portfolio"
	case containsAny(t, "cafe", "coffee", "shop", "store", "restaurant", "business", "company", "bakery", "salon", "studio", "카페", "가게", "상점", "식당", "회사", "매장"):
		return "business"
	case containsAny(t, "about me", "my profile", "profile", "myself", "프로필", "자기소개"):
		return "profile"
	default:
		return "page"
	}
}

func containsAny(s string, words ...string) bool {
	for _, w := range words {
		if strings.Contains(s, w) {
			return true
		}
	}
	return false
}

func titleCase(s string) string {
	words := strings.Fields(s)
	for i, w := range words {
		r := []rune(w)
		if len(r) > 0 && r[0] < 128 {
			r[0] = unicode.ToUpper(r[0])
		}
		words[i] = string(r)
	}
	return strings.Join(words, " ")
}

func clip(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > n {
		return strings.TrimSpace(string(r[:n]))
	}
	return string(r)
}

var (
	reCreate    = regexp.MustCompile(`(?i)\b(?:create|make|build|generate|start)\b.*?\b(?:site|website|page|portfolio|profile|homepage)\b\s*(?:about|for|on|of)?\s*(.*)$`)
	reCreateKo  = regexp.MustCompile(`^(.+?)\s*(?:에\s*(?:대한|관한)|소개|을|를)?\s*(?:사이트|웹사이트|홈페이지|페이지)\s*(?:를|을)?\s*(?:만들어|생성|제작)`)
	reMinimal   = regexp.MustCompile(`(?i)\bminimal|\bminimalist|\bsimpler|\bcleaner|\bsimplify|\bdeclutter|미니멀|심플|단순|깔끔`)
	rePageNo    = regexp.MustCompile(`(?i)\bpage\s*(\d+)|(\d+)\s*(?:번째|번\s*페이지|페이지)|\b(\d+)(?:st|nd|rd|th)\s+page`)
	reSection   = regexp.MustCompile(`(?i)\badd\b.*?\b(product|products|shop|menu|pricing|price|contact|gallery|faq|testimonial|testimonials|team|about)\b`)
	reSectionKo = regexp.MustCompile(`(상품|제품|메뉴|가격|연락|문의|갤러리|자주\s*묻는|후기|팀|소개)\S*\s*(?:섹션|영역|부분)?\s*(?:을|를)?\s*추가`)
	reTheme     = regexp.MustCompile(`(?i)\b(?:use|switch to|change to|apply)\b.*?\b(sunset|ink|neon|forest|paper|pop|corporate|pastel|noir|ocean)\b|\b(sunset|ink|neon|forest|paper|pop|corporate|pastel|noir|ocean)\b\s*(?:theme|design)|make it (dark|darker|minimal|bold|colorful|warm|calm)`)
	reRename    = regexp.MustCompile(`(?i)\b(?:rename|retitle)\b.*?\b(?:site|title)?\b\s*(?:to|as)\s+["“]?(.+?)["”]?\s*$|\btitle\s*(?:to|:)\s*["“]?(.+?)["”]?\s*$`)
)

// Generate implements Provider.
func (p LocalProvider) Generate(_ context.Context, req GenerateRequest) (GenerateResult, error) {
	prompt := strings.TrimSpace(req.Prompt)
	entry := entryOf(req.Files)
	src, hasEntry := req.Files[entry]
	conservative := req.Attempt > 1 // repair rounds fall back to the safest variant of the rule

	if m := reTheme.FindStringSubmatch(prompt); m != nil && hasEntry {
		want := firstNonEmpty(m[1], m[2])
		if want == "" {
			want = map[string]string{"dark": "neon", "darker": "noir", "minimal": "paper", "bold": "pop", "colorful": "pop", "warm": "sunset", "calm": "forest"}[strings.ToLower(m[3])]
		}
		out, summary, err := setTheme(src, strings.ToLower(want))
		if err != nil {
			return GenerateResult{}, err
		}
		return changed(entry, out, summary), nil
	}
	if m := reRename.FindStringSubmatch(prompt); m != nil && hasEntry {
		title := clip(firstNonEmpty(m[1], m[2]), 120)
		if title != "" {
			if s, ok := siteMember(src, "title"); ok {
				return changed(entry, replaceSpan(src, s, wvString(title)), fmt.Sprintf("Renamed the site to “%s”.", title)), nil
			}
		}
	}
	if pageNo, ok := minimalTarget(prompt); ok && hasEntry {
		out, summary, err := minimalize(src, pageNo, req.FocusPage, conservative)
		if err != nil {
			return GenerateResult{}, err
		}
		return changed(entry, out, summary), nil
	}
	if kind := sectionKind(prompt); kind != "" && hasEntry {
		out, summary := addSection(src, kind, req.FocusPage, conservative)
		return changed(entry, out, summary), nil
	}
	if topic, ok := createTopic(prompt); ok {
		out, summary := createSite(topic, prompt)
		return changed(entry, out, summary), nil
	}
	return GenerateResult{}, ErrNotUnderstood{Hint: "The built-in assistant is rule-based and did not recognise this request. Try: “create a site about a small coffee shop”, “add a product section”, “make page 2 more minimal”, “use the neon design” or “rename the site to …”."}
}

func firstNonEmpty(xs ...string) string {
	for _, x := range xs {
		if strings.TrimSpace(x) != "" {
			return strings.TrimSpace(x)
		}
	}
	return ""
}

func changed(path, content, summary string) GenerateResult {
	c := content
	return GenerateResult{Summary: summary, Files: map[string]*string{path: &c}}
}

func entryOf(files map[string]string) string {
	if _, ok := files["main.wview"]; ok {
		return "main.wview"
	}
	var views []string
	for p := range files {
		if strings.HasSuffix(p, ".wview") {
			views = append(views, p)
		}
	}
	if len(views) == 1 {
		return views[0]
	}
	return "main.wview"
}

// ---------------------------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------------------------

var reTopicLead = regexp.MustCompile(`(?i)^(?:(?:web)?site|homepage|page|about|for|on|of)\b\s*`)

func createTopic(prompt string) (string, bool) {
	if m := reCreate.FindStringSubmatch(prompt); m != nil {
		t := strings.Trim(strings.TrimSpace(m[1]), ".!?\"'“”")
		for {
			n := reTopicLead.ReplaceAllString(t, "")
			if n == t {
				break
			}
			t = n
		}
		if t == "" {
			t = "my site"
		}
		return t, true
	}
	if m := reCreateKo.FindStringSubmatch(prompt); m != nil {
		return strings.TrimSpace(m[1]), true
	}
	return "", false
}

func createSite(topic, prompt string) (string, string) {
	kind := kindFor(prompt)
	themeID, design := themeFor(prompt)
	title := clip(titleCase(strings.TrimPrefix(strings.TrimPrefix(topic, "a "), "an ")), 80)
	if title == "" {
		title = "My site"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "webster 1.0\n\nimport design %s from \"@webster/design/themes/%s\"\n\nsite {\n  title: %s\n  description: %s\n  kind: %s\n  design: %s\n}\n\n",
		design, themeID, wvString(title), wvString(clip("A WEBSTER site about "+topic, 200)), kind, design)
	fmt.Fprintf(&b, `page home "Home" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, justify: center) {
      Heading(level: 1) { %s }
      Text(variant: lead) { %s }
      ShareButton(target: site)
    }
  }
}
`, wvString(title), wvString(clip("Welcome! This site is about "+topic+".", 300)))
	switch kind {
	case "business":
		b.WriteString("\n" + pageBlock("offer", "What we offer", sectionSource("product", title)))
		b.WriteString("\n" + pageBlock("visit", "Visit", sectionSource("contact", title)))
	case "portfolio":
		b.WriteString("\n" + pageBlock("work", "Work", sectionSource("gallery", title)))
		b.WriteString("\n" + pageBlock("about", "About", sectionSource("about", title)))
	default:
		b.WriteString("\n" + pageBlock("about", "About", sectionSource("about", title)))
	}
	return b.String(), fmt.Sprintf("Created a %s site about “%s” with the %s design.", kind, clip(topic, 60), design)
}

func pageBlock(id, title, section string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "page %s %s {\n", id, wvString(title))
	for _, l := range strings.Split(strings.TrimRight(section, "\n"), "\n") {
		b.WriteString("  " + l + "\n")
	}
	b.WriteString("}\n")
	return b.String()
}

func sectionKind(prompt string) string {
	if m := reSection.FindStringSubmatch(prompt); m != nil {
		switch strings.ToLower(m[1]) {
		case "product", "products", "shop", "menu", "pricing", "price":
			return "product"
		case "contact":
			return "contact"
		case "gallery":
			return "gallery"
		case "faq":
			return "faq"
		case "testimonial", "testimonials":
			return "testimonials"
		case "team", "about":
			return "about"
		}
	}
	if m := reSectionKo.FindStringSubmatch(prompt); m != nil {
		switch {
		case containsAny(m[1], "상품", "제품", "메뉴", "가격"):
			return "product"
		case containsAny(m[1], "연락", "문의"):
			return "contact"
		case strings.Contains(m[1], "갤러리"):
			return "gallery"
		case strings.Contains(m[1], "자주"):
			return "faq"
		case strings.Contains(m[1], "후기"):
			return "testimonials"
		default:
			return "about"
		}
	}
	return ""
}

func sectionSource(kind, siteTitle string) string {
	switch kind {
	case "product":
		return `Section(padding: $space.lg) {
  Stack(gap: $space.md) {
    Heading(level: 2) { "Products" }
    Text { "A few favourites, made with care." }
    Card {
      Heading(level: 3) { "Signature" }
      Text { "Our most popular choice." }
      Text(variant: caption) { "₩ 6,000" }
    }
    Card {
      Heading(level: 3) { "Seasonal" }
      Text { "Available for a limited time." }
      Text(variant: caption) { "₩ 7,500" }
    }
    Card {
      Heading(level: 3) { "Classic" }
      Text { "Simple and reliable." }
      Text(variant: caption) { "₩ 5,000" }
    }
  }
}`
	case "contact":
		return `Section(padding: $space.lg) {
  Stack(gap: $space.md) {
    Heading(level: 2) { "Contact" }
    Text { "Questions? Send us a message on WEBSTER." }
    ShareButton(target: site)
  }
}`
	case "gallery":
		return `Section(padding: $space.lg) {
  Stack(gap: $space.md) {
    Heading(level: 2) { "Selected work" }
    Card {
      Heading(level: 3) { "Project one" }
      Text { "What it is and why it matters." }
    }
    Card {
      Heading(level: 3) { "Project two" }
      Text { "A short description of the result." }
    }
  }
}`
	case "faq":
		return `Section(padding: $space.lg) {
  Stack(gap: $space.md) {
    Heading(level: 2) { "Questions" }
    Card {
      Heading(level: 3) { "How does it work?" }
      Text { "Simply follow this site to get updates." }
    }
    Card {
      Heading(level: 3) { "Where can I find you?" }
      Text { "Right here on WEBSTER." }
    }
  }
}`
	case "testimonials":
		return `Section(padding: $space.lg) {
  Stack(gap: $space.md) {
    Heading(level: 2) { "What people say" }
    Quote(cite: "A happy visitor") { "Wonderful experience." }
    Quote(cite: "A regular") { "I keep coming back." }
  }
}`
	default:
		return fmt.Sprintf(`Section(padding: $space.lg) {
  Stack(gap: $space.md) {
    Heading(level: 2) { "About" }
    Text { %s }
  }
}`, wvString(clip("More about "+siteTitle+".", 200)))
	}
}

var sectionTitles = map[string]string{"product": "Products", "contact": "Contact", "gallery": "Gallery", "faq": "FAQ", "testimonials": "Testimonials", "about": "About"}

// addSection appends the section to the focused page (or a new page when there is no focus, or on repair rounds).
func addSection(src, kind, focus string, conservative bool) (string, string) {
	title := "My site"
	if s, ok := siteMember(src, "title"); ok {
		title = unquote(src[s.start:s.end])
	}
	section := sectionSource(kind, title)
	pages := pagesOf(src)
	if !conservative && focus != "" {
		for _, p := range pages {
			if p.name == focus {
				return insertBeforeClose(src, p.body, section), fmt.Sprintf("Added a %s section to the page “%s”.", strings.ToLower(sectionTitles[kind]), firstNonEmpty(p.title, p.name))
			}
		}
	}
	used := map[string]bool{}
	for _, p := range pages {
		used[p.name] = true
	}
	id := map[string]string{"product": "products", "contact": "contact", "gallery": "gallery", "faq": "faq", "testimonials": "testimonials", "about": "about"}[kind]
	base := id
	for i := 2; used[id]; i++ {
		id = base + "_" + strconv.Itoa(i)
	}
	out := strings.TrimRight(src, "\n") + "\n\n" + pageBlock(id, sectionTitles[kind], section)
	return out, fmt.Sprintf("Added a new page “%s” with a %s section.", sectionTitles[kind], strings.ToLower(sectionTitles[kind]))
}

// minimalTarget recognises "make page 2 more minimal" (page number, 0 = the focused page).
func minimalTarget(prompt string) (int, bool) {
	if !reMinimal.MatchString(prompt) {
		return 0, false
	}
	if m := rePageNo.FindStringSubmatch(prompt); m != nil {
		n, _ := strconv.Atoi(firstNonEmpty(m[1], m[2], m[3]))
		return n, true
	}
	return 0, true
}

// Decorative elements the "minimal" rule removes.
var decorative = map[string]bool{"Badge": true, "Divider": true, "Spacer": true, "Icon": true, "ReactionBar": true, "Chip": true, "Tag": true, "Quote": true}

func minimalize(src string, pageNo int, focus string, conservative bool) (string, string, error) {
	pages := pagesOf(src)
	if len(pages) == 0 {
		return "", "", ErrNotUnderstood{Hint: "The site has no pages to simplify."}
	}
	var target *topLevel
	switch {
	case pageNo > 0:
		if pageNo > len(pages) {
			return "", "", ErrNotUnderstood{Hint: fmt.Sprintf("The site has only %d page(s).", len(pages))}
		}
		target = &pages[pageNo-1]
	case focus != "":
		for i := range pages {
			if pages[i].name == focus {
				target = &pages[i]
			}
		}
	}
	if target == nil {
		target = &pages[0]
	}
	body := src[target.body.start:target.body.end]
	// 1. remove decorative elements
	spans := elementsIn(src, target.body, decorative)
	out := removeSpans(src, spans)
	removed := len(spans)
	// 2. more whitespace: larger section padding and stack gaps (not on repair rounds)
	newPages := pagesOf(out)
	var t2 *topLevel
	for i := range newPages {
		if newPages[i].name == target.name {
			t2 = &newPages[i]
		}
	}
	changes := []string{}
	if removed > 0 {
		changes = append(changes, fmt.Sprintf("removed %d decorative element(s)", removed))
	}
	if t2 != nil && !conservative {
		b := out[t2.body.start:t2.body.end]
		nb := strings.NewReplacer("padding: $space.md", "padding: $space.xl", "padding: $space.lg", "padding: $space.xl", "gap: $space.sm", "gap: $space.lg", "gap: $space.md", "gap: $space.lg").Replace(b)
		// Plain sections (no padding) get generous padding too.
		nb = regexp.MustCompile(`(?m)^(\s*)Section \{`).ReplaceAllString(nb, "${1}Section(padding: $$space.xl) {")
		if nb != b {
			changes = append(changes, "increased spacing")
			out = out[:t2.body.start] + nb + out[t2.body.end:]
		}
	}
	if len(changes) == 0 {
		_ = body
		return "", "", ErrNotUnderstood{Hint: fmt.Sprintf("The page “%s” is already minimal.", firstNonEmpty(target.title, target.name))}
	}
	sort.Strings(changes)
	return out, fmt.Sprintf("Made the page “%s” more minimal: %s.", firstNonEmpty(target.title, target.name), strings.Join(changes, ", ")), nil
}

var reDesignImport = regexp.MustCompile(`(?m)^import design ([A-Za-z_][A-Za-z0-9_]*) from "@webster/(?:design/)?themes/[a-z0-9_-]+"\n`)

func setTheme(src, id string) (string, string, error) {
	design := ""
	for _, th := range themes {
		if th.id == id {
			design = th.design
		}
	}
	if design == "" {
		return "", "", ErrNotUnderstood{Hint: "Unknown theme. Available: sunset, ink, neon, forest, paper, pop, corporate, pastel, noir, ocean."}
	}
	imp := fmt.Sprintf("import design %s from \"@webster/design/themes/%s\"\n", design, id)
	out := src
	if loc := reDesignImport.FindStringIndex(out); loc != nil {
		out = out[:loc[0]] + imp + reDesignImport.ReplaceAllString(out[loc[1]:], "")
	} else {
		// after the header line
		nl := strings.IndexByte(out, '\n')
		if nl < 0 {
			return "", "", ErrNotUnderstood{Hint: "The site has no header."}
		}
		out = out[:nl+1] + "\n" + imp + out[nl+1:]
	}
	if s, ok := siteMember(out, "design"); ok {
		out = replaceSpan(out, s, design)
	} else {
		decls := scanDecls(out)
		for _, d := range decls {
			if d.keyword == "site" && d.body.end > d.body.start {
				out = insertBeforeClose(out, d.body, "design: "+design)
				break
			}
		}
	}
	return out, fmt.Sprintf("Switched the design to %s.", design), nil
}
