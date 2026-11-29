package share

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// openGraph is the OpenAPI OpenGraph object.
type openGraph struct {
	Title        string    `json:"title"`
	Description  string    `json:"description"`
	URL          string    `json:"url"`
	CanonicalURL string    `json:"canonical_url"`
	Type         string    `json:"type"`
	SiteName     string    `json:"site_name"`
	Locale       string    `json:"locale"`
	Image        *ogImage  `json:"image"`
	TwitterCard  string    `json:"twitter_card"`
	Robots       string    `json:"robots"`
	ThemeColor   *string   `json:"theme_color"`
	AppLinks     appLinks  `json:"app_links"`
	card         cardInput // what the generated image shows (not serialised)
}

type ogImage struct {
	URL    string `json:"url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Alt    string `json:"alt"`
}

type appLinks struct {
	IOS     string `json:"ios,omitempty"`
	Android string `json:"android,omitempty"`
}

// cardInput is the content of a generated card image.
type cardInput struct {
	Title    string
	Subtitle string
	Color    string // #RRGGBB background
	Generic  bool
}

const (
	siteName       = "WEBSTER"
	genericTitle   = "WEBSTER"
	genericDesc    = "Websites as short-form social content."
	cardW, cardH   = 1200, 630
	maxTitleRunes  = 200
	maxDescRunes   = 300
	defaultCardHex = "#1F1B2E"
)

var (
	reSitePath  = regexp.MustCompile(`^/s/(sit_[0-9A-HJKMNP-TV-Z]{26})(?:/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?))?/?$`)
	reStoryPath = regexp.MustCompile(`^/st/(sto_[0-9A-HJKMNP-TV-Z]{26})/?$`)
	reHandle    = regexp.MustCompile(`^/@([a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_])(?:/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?))?/?$`)
	reCodePath  = regexp.MustCompile(`^/c/([0-9A-Za-z]{7,12})/?$`)
)

func truncRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n-1]) + "…"
}

// generic is the non-identifying card for anything an anonymous viewer cannot see (OpenAPI: robots=noindex).
func (m *Module) generic(path string) openGraph {
	u := m.origin() + path
	return openGraph{Title: genericTitle, Description: genericDesc, URL: u, CanonicalURL: u, Type: "website",
		SiteName: siteName, Locale: "en_US", TwitterCard: "summary", Robots: "noindex",
		card: cardInput{Title: genericTitle, Subtitle: genericDesc, Color: defaultCardHex, Generic: true}}
}

// openGraphFor evaluates a share path for an ANONYMOUS viewer (server-modules.md §2.17), so the result can be
// cached and shown to crawlers without leaking non-public content.
func (m *Module) openGraphFor(ctx context.Context, path string, depth int) (openGraph, error) {
	anon := types.Viewer{}
	if sm := reSitePath.FindStringSubmatch(path); sm != nil {
		return m.siteCard(ctx, path, sm[1], sm[2], nil)
	}
	if sm := reStoryPath.FindStringSubmatch(path); sm != nil {
		if m.stories == nil {
			return m.generic(path), nil
		}
		st, ok, err := m.stories.StoryByID(ctx, sm[1])
		if err != nil || !ok {
			return m.generic(path), err
		}
		return m.siteCard(ctx, path, st.SiteID, "", &st)
	}
	if sm := reHandle.FindStringSubmatch(path); sm != nil {
		res, err := m.resolve(ctx, anon, sm[1], sm[2], "")
		if err == nil {
			return m.siteCard(ctx, path, res.SiteID, "", nil)
		}
		if sm[2] != "" {
			return m.generic(path), nil
		}
		return m.profileCard(ctx, path, sm[1])
	}
	if sm := reCodePath.FindStringSubmatch(path); sm != nil && depth == 0 {
		l, err := m.linkByCode(ctx, sm[1])
		if err != nil || !l.usable(m.d.Clock.Now()) {
			return m.generic(path), nil
		}
		canon, visible, err := m.targetFor(ctx, anon, l.TargetType, l.TargetID)
		if err != nil || !visible {
			return m.generic(path), nil
		}
		u, err := url.Parse(canon)
		if err != nil {
			return m.generic(path), nil
		}
		og, err := m.openGraphFor(ctx, u.Path, depth+1)
		if err == nil {
			og.URL = m.origin() + path // the short URL itself; canonical_url stays the id URL
		}
		return og, err
	}
	return m.generic(path), nil
}

func (m *Module) siteCard(ctx context.Context, path, siteID, pageSlug string, story *Story) (openGraph, error) {
	anon := types.Viewer{}
	vs, err := m.loadViewable(ctx, anon, siteID)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return m.generic(path), nil
		}
		return openGraph{}, err
	}
	if story != nil && (vs.Story == nil || vs.Story.ID != story.ID) {
		return m.generic(path), nil
	}
	s := vs.Site
	owners, err := m.users.SummaryDTOs(ctx, []string{s.OwnerID}, anon)
	if err != nil {
		return openGraph{}, err
	}
	owner := owners[s.OwnerID]
	title := s.Title
	canonical := m.siteURL(s.ID, "")
	if pageSlug != "" {
		pages, err := m.pagesOf(ctx, s.ID)
		if err != nil {
			return openGraph{}, err
		}
		found := false
		for _, p := range pages {
			if p.Slug == pageSlug {
				found = true
				if p.Title != "" && p.Title != s.Title {
					title = p.Title + " · " + s.Title
				}
				canonical = m.siteURL(s.ID, p.Slug)
			}
		}
		if !found {
			return m.generic(path), nil
		}
	}
	if story != nil {
		canonical = m.storyURL(story.ID)
		title = owner.DisplayName + " · Story"
	}
	meta := m.buildMetaOf(ctx, s.PublishedBuildID)
	desc := s.Description
	if desc == "" {
		desc = meta.Description
	}
	if desc == "" {
		desc = "A site by " + owner.DisplayName + " (@" + owner.Handle + ") on WEBSTER."
	}
	og := openGraph{Title: truncRunes(title, maxTitleRunes), Description: truncRunes(desc, maxDescRunes), URL: canonical,
		CanonicalURL: canonical, Type: "website", SiteName: siteName, Locale: ogLocale(s.Lang),
		TwitterCard: "summary_large_image", Robots: "noindex"}
	if s.Kind == "profile" {
		og.Type = "profile"
	} else if story != nil || s.Kind == "story" {
		og.Type = "article"
	}
	// D-5.5: only public, listable sites may be indexed.
	if s.Visibility == "public" && story == nil {
		if ok, err := m.d.Policy.CanListSite(ctx, anon, vs.Ref, policy.SurfaceExplore); err == nil && ok {
			og.Robots = "index"
		}
	}
	color := defaultCardHex
	if meta.Primary != "" {
		c := meta.Primary
		og.ThemeColor = &c
		color = c
	}
	og.card = cardInput{Title: s.Title, Subtitle: owner.DisplayName + "  @" + owner.Handle, Color: color}
	if cover := m.coverOf(ctx, s, anon); cover != nil {
		// Visible to anonymous viewers (policy.CanViewAsset through media.Refs): the stable content URL, resized.
		alt := s.Title
		if cover.Alt != nil && *cover.Alt != "" {
			alt = *cover.Alt
		}
		og.Image = &ogImage{URL: m.origin() + "/v1/media/" + cover.ID + "/content?w=1200&h=630&fit=cover", Width: cardW, Height: cardH, Alt: truncRunes(alt, 200)}
	} else {
		og.Image = &ogImage{URL: m.origin() + "/v1/og/image?path=" + url.QueryEscape(path), Width: cardW, Height: cardH, Alt: truncRunes(s.Title, 200)}
	}
	deep := strings.TrimPrefix(canonical, m.origin())
	og.AppLinks = appLinks{IOS: "webster:/" + deep, Android: "webster:/" + deep}
	return og, nil
}

func (m *Module) profileCard(ctx context.Context, path, handle string) (openGraph, error) {
	anon := types.Viewer{}
	uid, _, err := m.users.ResolveHandle(ctx, handle)
	if err != nil {
		return m.generic(path), nil
	}
	acc, err := m.d.Policy.CanViewProfile(ctx, anon, uid)
	if err != nil {
		return openGraph{}, err
	}
	if acc != policy.ProfileFull {
		return m.generic(path), nil
	}
	u, err := m.users.Get(ctx, uid)
	if err != nil {
		return m.generic(path), nil
	}
	canonical := m.origin() + "/u/" + u.ID
	desc := u.Bio
	if desc == "" {
		desc = u.DisplayName + " (@" + u.Handle + ") on WEBSTER."
	}
	og := openGraph{Title: truncRunes(u.DisplayName+" (@"+u.Handle+")", maxTitleRunes), Description: truncRunes(desc, maxDescRunes),
		URL: canonical, CanonicalURL: canonical, Type: "profile", SiteName: siteName, Locale: ogLocale(u.Locale),
		TwitterCard: "summary_large_image", Robots: "noindex",
		card: cardInput{Title: u.DisplayName, Subtitle: "@" + u.Handle, Color: defaultCardHex}}
	og.Image = &ogImage{URL: m.origin() + "/v1/og/image?path=" + url.QueryEscape(path), Width: cardW, Height: cardH, Alt: truncRunes(u.DisplayName, 200)}
	og.AppLinks = appLinks{IOS: "webster://u/" + u.ID, Android: "webster://u/" + u.ID}
	return og, nil
}

func ogLocale(lang string) string {
	if len(lang) < 2 {
		return "en_US"
	}
	return strings.ReplaceAll(lang, "-", "_")
}

// buildMeta is immutable per build: the theme colour from the WIR design tokens.
type buildMeta struct {
	Primary     string
	Description string // wir.site.description (the authored one; sites.description is the Studio setting)
}

var reHex = regexp.MustCompile(`^#([0-9A-Fa-f]{6})(?:[0-9A-Fa-f]{2})?$`)

func (m *Module) buildMetaOf(ctx context.Context, buildID string) buildMeta {
	if buildID == "" {
		return buildMeta{}
	}
	if v, ok := m.meta.get(buildID); ok {
		return v
	}
	var out buildMeta
	b, err := m.builds.Get(ctx, buildID)
	if err != nil || !b.Succeeded() {
		return out
	}
	rc, err := m.builds.OpenBundle(ctx, b)
	if err != nil {
		return out
	}
	defer rc.Close()
	zr, err := gzip.NewReader(io.LimitReader(rc, 2<<20))
	if err != nil {
		return out
	}
	var env struct {
		WIR struct {
			Site struct {
				Description string `json:"description"`
			} `json:"site"`
			Design struct {
				Tokens map[string]json.RawMessage `json:"tokens"`
			} `json:"design"`
		} `json:"wir"`
	}
	if err := json.NewDecoder(io.LimitReader(zr, 16<<20)).Decode(&env); err != nil {
		return out
	}
	out.Description = env.WIR.Site.Description
	var c struct {
		Hex string `json:"hex"`
	}
	if raw, ok := env.WIR.Design.Tokens["color.primary"]; ok && json.Unmarshal(raw, &c) == nil {
		if sm := reHex.FindStringSubmatch(c.Hex); sm != nil {
			out.Primary = "#" + strings.ToUpper(sm[1])
		}
	}
	m.meta.put(buildID, out)
	return out
}

// getOpenGraph: OG / Twitter metadata for a share path, always as an anonymous viewer.
func (m *Module) getOpenGraph(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	og, err := m.openGraphFor(r.Context(), path, 0)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// Anonymous data only, but it changes with settings: short shared caching.
	w.Header().Set("Cache-Control", "public, max-age=60")
	httpx.JSON(w, http.StatusOK, og)
}
