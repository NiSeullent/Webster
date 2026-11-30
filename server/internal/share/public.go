package share

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"webster/server/internal/compile"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/sites"
)

// ---------------------------------------------------------------------------------------------------------------
// DTOs (OpenAPI PublicSite, SitePage, BundleRef, SiteViewerState, SiteCard, SiteResolution)
// ---------------------------------------------------------------------------------------------------------------

type bundleRef struct {
	BuildID    string `json:"build_id"`
	Integrity  string `json:"integrity"`
	BundleURL  string `json:"bundle_url"`
	Bytes      int    `json:"bytes"`
	WIRVersion string `json:"wir_version"`
}

type sitePage struct {
	ID       string `json:"id"`
	Key      string `json:"key"`
	Slug     string `json:"slug"`
	Title    string `json:"title"`
	Position int    `json:"position"`
	Hidden   bool   `json:"hidden"`
	URL      string `json:"url"`
	// Moderated is set (true) for the owner only, on a page moderation removed or hid from everyone else.
	Moderated *bool `json:"moderated,omitempty"`
}

type storyRef struct {
	StoryID   string    `json:"story_id"`
	ExpiresAt time.Time `json:"expires_at"`
}

type viewerState struct {
	IsOwner          bool     `json:"is_owner"`
	Reactions        []string `json:"reactions"`
	Bookmarked       bool     `json:"bookmarked"`
	FollowingOwner   bool     `json:"following_owner"`
	CanComment       bool     `json:"can_comment"`
	CanReact         bool     `json:"can_react"`
	CanSignGuestbook bool     `json:"can_sign_guestbook"`
	CanDMOwner       bool     `json:"can_dm_owner"`
}

type publicSite struct {
	ID               string            `json:"id"`
	Kind             string            `json:"kind"`
	Title            string            `json:"title"`
	Description      string            `json:"description"`
	Lang             string            `json:"lang"`
	Cover            *types.AssetRef   `json:"cover"`
	Owner            types.UserSummary `json:"owner"`
	Visibility       string            `json:"visibility"`
	Pages            []sitePage        `json:"pages"`
	Build            bundleRef         `json:"build"`
	Tags             []string          `json:"tags"`
	Category         *string           `json:"category"`
	PublishedAt      time.Time         `json:"published_at"`
	UpdatedAt        time.Time         `json:"updated_at"`
	ShareURL         string            `json:"share_url"`
	GuestbookID      string            `json:"guestbook_id"`
	BusinessID       *string           `json:"business_id"`
	CommentsEnabled  bool              `json:"comments_enabled"`
	ReactionsEnabled bool              `json:"reactions_enabled"`
	Counts           Counts            `json:"counts"`
	Story            *storyRef         `json:"story"`
	Viewer           *viewerState      `json:"viewer"`
}

type siteCard struct {
	ID          string            `json:"id"`
	Owner       types.UserSummary `json:"owner"`
	Kind        string            `json:"kind"`
	Title       string            `json:"title"`
	Description string            `json:"description"`
	Cover       *types.AssetRef   `json:"cover"`
	PageCount   int               `json:"page_count"`
	Tags        []string          `json:"tags"`
	PublishedAt *time.Time        `json:"published_at"`
	ShareURL    string            `json:"share_url"`
	Counts      Counts            `json:"counts"`
}

type siteResolution struct {
	SiteID         string  `json:"site_id"`
	Kind           string  `json:"kind"`
	PageSlug       *string `json:"page_slug"`
	CanonicalURL   string  `json:"canonical_url"`
	OwnerHandle    string  `json:"owner_handle"`
	RedirectedFrom *string `json:"redirected_from"`
}

// ---------------------------------------------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------------------------------------------

// viewable is a published site the viewer may render, with its policy ref and (for story sites) its story.
type viewable struct {
	Site  sites.Site
	Ref   policy.SiteRef
	Story *Story
}

// loadViewable applies policy.CanViewSite. Every denial (missing, deleted, removed, unpublished, expired, blocked
// either way, audience) is 404 (data-model.md §5: "not visible" = not found), except an age-restricted site for an
// anonymous viewer: 401 unauthenticated, the sign-in prompt of D-5.4 (the site is public, so nothing is revealed).
// A site without a published build has nothing to render, even for its owner.
func (m *Module) loadViewable(ctx context.Context, v types.Viewer, siteID string) (viewable, error) {
	var out viewable
	if !validID(siteID, "sit_") {
		return out, httpx.ErrNotFound()
	}
	s, err := m.sites.Get(ctx, siteID)
	if err != nil {
		return out, notFoundOr(err)
	}
	ref := s.Ref()
	if s.Kind == "story" {
		st, ok, err := m.storyBySite(ctx, s.ID)
		if err != nil {
			return out, err
		}
		if ok {
			out.Story = &st
			ref.StoryExpired = st.Deleted || !st.ExpiresAt.After(m.d.Clock.Now())
			ref.StoryID = st.ID
		}
	}
	d, err := m.d.Policy.CanViewSite(ctx, v, ref)
	if err != nil {
		return out, err
	}
	if !d.Allowed && d.Reason == policy.ReasonUnauthenticated && s.PublishedBuildID != "" && s.DeletedAt == nil {
		return out, d.Err()
	}
	if !d.Allowed || s.PublishedBuildID == "" || s.DeletedAt != nil {
		return out, httpx.ErrNotFound()
	}
	out.Site, out.Ref = s, ref
	return out, nil
}

// invisible reports a loadViewable denial (not found, or the anonymous sign-in prompt of an age-restricted site).
func invisible(err error) bool {
	return httpx.IsCode(err, "not_found") || httpx.IsCode(err, "unauthenticated")
}

// sharedCacheable reports whether a response about the site may be stored by shared caches: only when an anonymous
// viewer gets exactly the same answer (public, not age-restricted, owner active, not removed). Everything else is
// per-viewer (ADR-0821 §3).
func (m *Module) sharedCacheable(ctx context.Context, vs viewable) bool {
	if vs.Site.Visibility != "public" {
		return false
	}
	d, err := m.d.Policy.CanViewSite(ctx, types.Viewer{}, vs.Ref)
	return err == nil && d.Allowed
}

// PublicBundleMaxAge bounds how long shared caches keep a public bundle: a moderation removal, a visibility change
// or a deletion reaches CDNs within this time (ADR-0821 §3). Revalidation is cheap (ETag = bundle SHA-256).
const PublicBundleMaxAge = 300

func (m *Module) storyBySite(ctx context.Context, siteID string) (Story, bool, error) {
	if m.stories == nil {
		return Story{}, false, nil
	}
	return m.stories.StoryBySite(ctx, siteID)
}

func notFoundOr(err error) error {
	if e := httpx.AsError(err); e != nil && e.Status == http.StatusNotFound {
		return httpx.ErrNotFound()
	}
	return err
}

func validID(id, prefix string) bool {
	if !strings.HasPrefix(id, prefix) || len(id) != len(prefix)+26 {
		return false
	}
	for _, c := range id[len(prefix):] {
		if !(c >= '0' && c <= '9' || c >= 'A' && c <= 'Z') || c == 'I' || c == 'L' || c == 'O' || c == 'U' {
			return false
		}
	}
	return true
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) pagesOf(ctx context.Context, siteID string) ([]sitePage, error) {
	ps, err := m.sites.Pages(ctx, siteID)
	if err != nil {
		return nil, err
	}
	out := make([]sitePage, 0, len(ps))
	for _, p := range ps {
		out = append(out, sitePage{ID: p.ID, Key: p.Key, Slug: p.Slug, Title: p.Title, Position: p.Position,
			Hidden: p.Hidden, URL: m.siteURL(siteID, p.Slug)})
	}
	return out, nil
}

func (m *Module) bundleRefOf(ctx context.Context, siteID, buildID string) (bundleRef, compile.Build, error) {
	b, err := m.builds.Get(ctx, buildID)
	if err != nil {
		return bundleRef{}, b, notFoundOr(err)
	}
	if !b.Succeeded() || b.SiteID != siteID || b.ContentHash == nil {
		return bundleRef{}, b, httpx.ErrNotFound()
	}
	ref := bundleRef{BuildID: b.ID, Integrity: *b.ContentHash, BundleURL: m.bundleURL(siteID, b.ID), WIRVersion: "1.0"}
	if b.BundleBytes != nil {
		ref.Bytes = *b.BundleBytes
	}
	if b.WIRVersion != nil && *b.WIRVersion != "" {
		ref.WIRVersion = *b.WIRVersion
	}
	return ref, b, nil
}

func (m *Module) countsOf(ctx context.Context, ids []string) map[string]Counts {
	out := map[string]Counts{}
	if m.counts == nil || len(ids) == 0 {
		return out
	}
	c, err := m.counts.SiteCounts(ctx, ids)
	if err != nil {
		m.log.Warn("site counts unavailable", "err", err)
		return out
	}
	return c
}

func (m *Module) coverOf(ctx context.Context, s sites.Site, v types.Viewer) *types.AssetRef {
	if s.CoverAssetID == nil {
		return nil
	}
	refs, err := m.media.Refs(ctx, []string{*s.CoverAssetID}, v)
	if err != nil {
		return nil
	}
	if r, ok := refs[*s.CoverAssetID]; ok {
		return &r
	}
	return nil
}

func (m *Module) guestbookOf(ctx context.Context, s sites.Site) (policy.GuestbookRef, string, error) {
	if s.Kind != "profile" && m.siteGB != nil {
		if id, ok, err := m.siteGB.SiteGuestbookID(ctx, s.ID); err != nil {
			return policy.GuestbookRef{}, "", err
		} else if ok {
			return policy.GuestbookRef{}, id, nil
		}
	}
	// data-model.md §4.8: a profile site uses the user guestbook. Until the guestbook module provides site guestbooks,
	// other kinds fall back to it as well (ADR-0725 §4).
	ref, ok, err := m.guestbooks.UserGuestbook(ctx, s.OwnerID)
	if err != nil || !ok {
		return ref, "", err
	}
	return ref, ref.ID, nil
}

func (m *Module) renderPublicSite(ctx context.Context, v types.Viewer, vs viewable) (publicSite, error) {
	s := vs.Site
	pv, err := m.pagesFor(ctx, v, s.ID, s.OwnerID)
	if err != nil {
		return publicSite{}, err
	}
	pages := pv.pages
	build, b, err := m.bundleRefOf(ctx, s.ID, s.PublishedBuildID)
	if err != nil {
		return publicSite{}, err
	}
	if len(pv.removed) > 0 {
		// Non-owners get the derived bundle without the moderated pages (moderated.go).
		f, err := m.bundleWithout(ctx, b, pv.removed)
		if errors.Is(err, errAllPagesRemoved) {
			return publicSite{}, httpx.ErrNotFound()
		}
		if err != nil {
			return publicSite{}, err
		}
		build.Integrity, build.Bytes = f.contentHash, len(f.data)
	}
	owners, err := m.users.SummaryDTOs(ctx, []string{s.OwnerID}, v)
	if err != nil {
		return publicSite{}, err
	}
	owner, ok := owners[s.OwnerID]
	if !ok {
		return publicSite{}, httpx.ErrNotFound()
	}
	gbRef, gbID, err := m.guestbookOf(ctx, s)
	if err != nil {
		return publicSite{}, err
	}
	if gbID == "" {
		return publicSite{}, httpx.ErrUnavailable("The guestbook is not available.")
	}
	out := publicSite{ID: s.ID, Kind: s.Kind, Title: s.Title, Description: s.Description, Lang: langOr(s.Lang),
		Cover: m.coverOf(ctx, s, v), Owner: owner, Visibility: s.Visibility, Pages: pages, Build: build,
		Tags: nonNil(s.Tags), Category: s.Category, UpdatedAt: s.UpdatedAt, ShareURL: m.siteURL(s.ID, ""),
		GuestbookID: gbID, CommentsEnabled: s.CommentsEnabled, ReactionsEnabled: s.ReactionsEnabled}
	switch {
	case s.LastPublishedAt != nil:
		out.PublishedAt = *s.LastPublishedAt
	case s.FirstPublishedAt != nil:
		out.PublishedAt = *s.FirstPublishedAt
	default:
		out.PublishedAt = s.UpdatedAt
	}
	if m.business != nil {
		if bid, err := m.business.BusinessIDOf(ctx, s.OwnerID); err == nil && bid != "" {
			out.BusinessID = &bid
		}
	}
	if out.Description == "" {
		out.Description = m.buildMetaOf(ctx, s.PublishedBuildID).Description
	}
	out.Counts = m.countsOf(ctx, []string{s.ID})[s.ID]
	if vs.Story != nil {
		out.Story = &storyRef{StoryID: vs.Story.ID, ExpiresAt: vs.Story.ExpiresAt.UTC()}
		out.ShareURL = m.storyURL(vs.Story.ID)
	}
	if !v.Anonymous() {
		vsr, err := m.viewerState(ctx, v, vs, gbRef, gbID)
		if err != nil {
			return publicSite{}, err
		}
		out.Viewer = &vsr
	}
	return out, nil
}

func (m *Module) viewerState(ctx context.Context, v types.Viewer, vs viewable, gb policy.GuestbookRef, gbID string) (viewerState, error) {
	s := vs.Site
	st := viewerState{IsOwner: v.UserID == s.OwnerID, Reactions: []string{}}
	rel, err := m.d.Policy.Relation(ctx, v.UserID, s.OwnerID)
	if err != nil {
		return st, err
	}
	st.FollowingOwner = rel.Following
	target := policy.TargetRef{Site: vs.Ref, Type: "site", ID: s.ID}
	if vs.Story != nil {
		target = policy.TargetRef{Site: vs.Ref, Type: "story", ID: vs.Story.ID}
	}
	if d, err := m.d.Policy.CanComment(ctx, v, target); err == nil {
		st.CanComment = d.Allowed
	}
	if d, err := m.d.Policy.CanReact(ctx, v, target); err == nil {
		st.CanReact = d.Allowed
	}
	if gb.ID != "" && gb.ID == gbID {
		if d, err := m.d.Policy.CanSignGuestbook(ctx, v, gb, false); err == nil {
			st.CanSignGuestbook = d.Allowed
		}
	}
	if !st.IsOwner {
		if mode, err := m.d.Policy.CanDM(ctx, v.UserID, s.OwnerID, false); err == nil {
			st.CanDMOwner = mode != policy.DMDeny
		}
	}
	if m.engage != nil {
		if r, b, err := m.engage.ViewerEngagement(ctx, v, s.ID); err == nil {
			st.Reactions, st.Bookmarked = nonNil(r), b
		}
	}
	return st, nil
}

func langOr(l string) string {
	if len(l) < 2 {
		return "en"
	}
	return l
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// ---------------------------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------------------------

// getPublicSite: published metadata for rendering (policy.CanViewSite; 404 otherwise). Per-viewer data, never cached.
func (m *Module) getPublicSite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	vs, err := m.loadViewable(ctx, v, httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderPublicSite(ctx, v, vs)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	httpx.JSON(w, http.StatusOK, out)
}

// listSitePages: the published page index (same access as getPublicSite).
func (m *Module) listSitePages(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	vs, err := m.loadViewable(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	pv, err := m.pagesFor(ctx, httpx.ViewerFrom(r), vs.Site.ID, vs.Site.OwnerID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	httpx.JSON(w, http.StatusOK, map[string]any{"items": pv.pages})
}

// getSiteBundle streams the .wvb of the current published build (or the site's story build) after CanViewSite.
// Public sites an anonymous viewer may see: `public, max-age=300` with the bundle hash as ETag (ADR-0821 §3 replaces
// the year-long `immutable` of ADR-0725 §2: removal and re-scoping must reach CDNs). Everything else (other
// visibilities, age-restricted sites): `private, no-cache` + `Vary: Cookie, Authorization`, so shared caches never
// store it.
func (m *Module) getSiteBundle(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	vs, err := m.loadViewable(ctx, v, httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	buildID := httpx.PathParam(r, "buildId")
	current := buildID == vs.Site.PublishedBuildID || (vs.Story != nil && buildID == vs.Story.BuildID)
	if !current {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	_, b, err := m.bundleRefOf(ctx, vs.Site.ID, buildID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// Moderated pages: non-owners get the derived bundle, and no response of this URL may reach a shared cache
	// while the owner's and everyone else's bytes differ.
	var derived *filteredBundle
	moderated := false
	if buildID == vs.Site.PublishedBuildID {
		pv, err := m.pagesFor(ctx, v, vs.Site.ID, vs.Site.OwnerID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		mod, err := m.moderatedPages(ctx, vs.Site.ID, vs.Site.OwnerID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		moderated = len(mod) > 0
		if len(pv.removed) > 0 {
			f, err := m.bundleWithout(ctx, b, pv.removed)
			if errors.Is(err, errAllPagesRemoved) {
				httpx.WriteError(w, r, httpx.ErrNotFound())
				return
			}
			if err != nil {
				httpx.WriteError(w, r, httpx.ErrUnavailable("").WithCause(err))
				return
			}
			derived = &f
		}
	}
	h := w.Header()
	etag := ""
	if derived != nil {
		etag = strconv.Quote(derived.sha256)
		h.Set("ETag", etag)
	} else if b.BundleSHA256 != nil {
		etag = strconv.Quote(*b.BundleSHA256)
		h.Set("ETag", etag)
	}
	if !moderated && m.sharedCacheable(ctx, vs) {
		h.Set("Cache-Control", "public, max-age="+strconv.Itoa(PublicBundleMaxAge))
	} else {
		h.Set("Cache-Control", "private, no-cache")
		h.Set("Vary", "Cookie, Authorization")
	}
	if etag != "" && r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if derived != nil {
		h.Set("Content-Type", compile.BundleContentType)
		h.Set("Content-Length", strconv.Itoa(len(derived.data)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(derived.data)
		return
	}
	rc, err := m.builds.OpenBundle(ctx, b)
	if err != nil {
		httpx.WriteError(w, r, httpx.ErrUnavailable("").WithCause(err))
		return
	}
	defer rc.Close()
	h.Set("Content-Type", compile.BundleContentType)
	if b.BundleBytes != nil {
		h.Set("Content-Length", strconv.Itoa(*b.BundleBytes))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, rc)
}

// resolveSite resolves /@handle[/slug][?page=] to the immutable id URL. Renamed handles resolve through the handle
// history (redirected_from). Invisible or unknown → 404.
func (m *Module) resolveSite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	q := r.URL.Query()
	res, err := m.resolve(ctx, v, q.Get("handle"), q.Get("slug"), q.Get("page"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

func (m *Module) resolve(ctx context.Context, v types.Viewer, handle, slug, page string) (siteResolution, error) {
	var out siteResolution
	uid, from, err := m.users.ResolveHandle(ctx, strings.ToLower(handle))
	if err != nil {
		return out, notFoundOr(err)
	}
	if uid == "" {
		return out, httpx.ErrNotFound()
	}
	u, err := m.users.Get(ctx, uid)
	if err != nil {
		return out, notFoundOr(err)
	}
	var siteID string
	if slug == "" {
		if u.ProfileSiteID == nil {
			return out, httpx.ErrNotFound()
		}
		siteID = *u.ProfileSiteID
	} else if siteID, err = m.sites.ResolveSlug(ctx, uid, slug); err != nil {
		return out, notFoundOr(err)
	}
	vs, err := m.loadViewable(ctx, v, siteID)
	if err != nil {
		return out, err
	}
	out = siteResolution{SiteID: vs.Site.ID, Kind: vs.Site.Kind, CanonicalURL: m.siteURL(vs.Site.ID, ""), OwnerHandle: u.Handle}
	if page != "" {
		pages, err := m.pagesOf(ctx, vs.Site.ID)
		if err != nil {
			return out, err
		}
		found := false
		for _, p := range pages {
			if p.Slug == page {
				found = true
			}
		}
		if !found {
			return out, httpx.ErrNotFound()
		}
		out.PageSlug = &page
		out.CanonicalURL = m.siteURL(vs.Site.ID, page)
	}
	if from != "" {
		out.RedirectedFrom = &from
	}
	return out, nil
}

// listUserSites: the profile site list (data-model.md §5.3: public, followers/friends when eligible, private for the
// owner only; unlisted never), through policy.FilterListable(SurfaceProfile).
func (m *Module) listUserSites(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	uid := httpx.PathParam(r, "userId")
	pr, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !validID(uid, "usr_") {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if _, err := m.users.Get(ctx, uid); err != nil {
		httpx.WriteError(w, r, notFoundOr(err))
		return
	}
	access, err := m.d.Policy.CanViewProfile(ctx, v, uid)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if access == policy.ProfileNone {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	var kinds, exclude []string
	if k := r.URL.Query().Get("kind"); k != "" {
		kinds = []string{k}
	}
	if k := r.URL.Query().Get("exclude_kind"); k != "" { // the profile Sites tab: exclude_kind=story
		exclude = []string{k}
	}
	page, err := m.sites.ListPublishedByOwner(ctx, uid, kinds, exclude, pr)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	refs := make([]policy.SiteRef, 0, len(page.Items))
	byID := map[string]sites.Site{}
	for _, s := range page.Items {
		refs = append(refs, s.Ref())
		byID[s.ID] = s
	}
	listable, err := m.d.Policy.FilterListable(ctx, v, refs, policy.SurfaceProfile)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list := make([]sites.Site, 0, len(listable))
	for _, ref := range listable {
		list = append(list, byID[ref.ID])
	}
	cards, err := m.siteCards(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if page.NextCursor != nil {
		next = *page.NextCursor
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(cards, next))
}

func (m *Module) siteCards(ctx context.Context, v types.Viewer, list []sites.Site) ([]siteCard, error) {
	owners := map[string]bool{}
	ids := make([]string, 0, len(list))
	var covers []string
	for _, s := range list {
		owners[s.OwnerID] = true
		ids = append(ids, s.ID)
		if s.CoverAssetID != nil {
			covers = append(covers, *s.CoverAssetID)
		}
	}
	ownerIDs := make([]string, 0, len(owners))
	for id := range owners {
		ownerIDs = append(ownerIDs, id)
	}
	sums, err := m.users.SummaryDTOs(ctx, ownerIDs, v)
	if err != nil {
		return nil, err
	}
	coverRefs, err := m.media.Refs(ctx, covers, v)
	if err != nil {
		return nil, err
	}
	counts := m.countsOf(ctx, ids)
	out := make([]siteCard, 0, len(list))
	for _, s := range list {
		owner, ok := sums[s.OwnerID]
		if !ok {
			continue
		}
		c := siteCard{ID: s.ID, Owner: owner, Kind: s.Kind, Title: s.Title, Description: s.Description,
			Tags: nonNil(s.Tags), PublishedAt: s.LastPublishedAt, ShareURL: m.siteURL(s.ID, ""), Counts: counts[s.ID]}
		if s.CoverAssetID != nil {
			if ref, ok := coverRefs[*s.CoverAssetID]; ok {
				c.Cover = &ref
			}
		}
		if s.PublishedBuildID != "" {
			if man, err := m.builds.Manifest(ctx, s.PublishedBuildID); err == nil {
				for _, p := range man.Pages {
					if !p.Hidden {
						c.PageCount++
					}
				}
			}
		}
		out = append(out, c)
	}
	return out, nil
}
