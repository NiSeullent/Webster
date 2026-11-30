package policy

import (
	"context"
	"sync"
	"time"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
)

// Policy is the access-decision interface every module uses (server-modules.md §3).
type Policy interface {
	Relation(ctx context.Context, viewerID, ownerID string) (Relation, error)

	CanViewProfile(ctx context.Context, v types.Viewer, ownerID string) (ProfileAccess, error)
	CanViewFollowLists(ctx context.Context, v types.Viewer, ownerID string) (Decision, error)

	CanViewSite(ctx context.Context, v types.Viewer, s SiteRef) (Decision, error)
	CanListSite(ctx context.Context, v types.Viewer, s SiteRef, surface Surface) (bool, error)
	FilterListable(ctx context.Context, v types.Viewer, sites []SiteRef, surface Surface) ([]SiteRef, error)
	CanEditSite(ctx context.Context, v types.Viewer, s SiteRef) (Decision, error)

	CanViewStory(ctx context.Context, v types.Viewer, s SiteRef, expiresAt time.Time) (Decision, error)
	CanViewStoryViewers(ctx context.Context, v types.Viewer, storyOwnerID string) (Decision, error)

	CanComment(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error)
	CanReact(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error)
	CanBookmark(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error)
	CanModerateComment(ctx context.Context, v types.Viewer, siteOwnerID, authorID string) (Decision, error)

	CanFollow(ctx context.Context, v types.Viewer, targetID string) (Decision, error)
	CanFriendRequest(ctx context.Context, v types.Viewer, targetID string) (Decision, error)
	CanDM(ctx context.Context, senderID, recipientID string, existingActive bool) (DMMode, error)

	CanSignGuestbook(ctx context.Context, v types.Viewer, g GuestbookRef, private bool) (Decision, error)
	CanViewGuestbookEntry(ctx context.Context, v types.Viewer, g GuestbookRef, authorID, visibility, status string) (bool, error)

	CanViewAsset(ctx context.Context, v types.Viewer, a AssetRef) (Decision, error)
	CanViewCollection(ctx context.Context, v types.Viewer, c CollectionRef) (Decision, error)

	// CanViewContent is the moderation gate (P-3.1 "flags") of content types that have no Can* of their own
	// (guestbook entries, messages, …): `removed`/`hidden` ⇒ not found for everyone but the content's owner.
	CanViewContent(ctx context.Context, v types.Viewer, targetType, targetID, ownerID string) (Decision, error)
	// HiddenContent is the batch form: the ids (of targetType, keyed id → owner) the viewer must not see.
	HiddenContent(ctx context.Context, v types.Viewer, targetType string, owners map[string]string) (map[string]bool, error)
	// UnlistedContent is the listing form of HiddenContent for content without a SiteRef (products, services,
	// businesses, listings): HiddenContent plus, on Feed and Explore, `limited_reach` for everyone (D-5.6, as
	// listable does for sites).
	UnlistedContent(ctx context.Context, v types.Viewer, targetType string, owners map[string]string, surface Surface) (map[string]bool, error)

	CanTransact(ctx context.Context, v types.Viewer, sellerID string) (Decision, error)
	CanAdmin(ctx context.Context, v types.Viewer, role string) (Decision, error)

	VisibleUserIDs(ctx context.Context, v types.Viewer, ids []string, surface Surface) (map[string]bool, error)
}

// Engine implements Policy over injected sources. Sources may be replaced at wiring time (for example A05's cached
// social graph replaces the default Postgres relation source); a nil FlagSource means "no flags".
type Engine struct {
	mu            sync.RWMutex
	relSrc        RelationSource
	users         UserStateSource
	privacy       PrivacySource
	flags         FlagSource
	messageAssets MessageAssetSource
	stories       StorySource
	now           func() time.Time
}

var _ Policy = (*Engine)(nil)

// New returns an engine. now may be nil (time.Now).
func New(relations RelationSource, users UserStateSource, privacy PrivacySource, flags FlagSource, now func() time.Time) *Engine {
	if now == nil {
		now = time.Now
	}
	return &Engine{relSrc: relations, users: users, privacy: privacy, flags: flags, now: now}
}

// SetRelationSource replaces the relation source.
func (e *Engine) SetRelationSource(s RelationSource) { e.mu.Lock(); e.relSrc = s; e.mu.Unlock() }

// SetUserStateSource replaces the user status source.
func (e *Engine) SetUserStateSource(s UserStateSource) { e.mu.Lock(); e.users = s; e.mu.Unlock() }

// SetPrivacySource replaces the privacy source.
func (e *Engine) SetPrivacySource(s PrivacySource) { e.mu.Lock(); e.privacy = s; e.mu.Unlock() }

// SetFlagSource replaces the flag source.
func (e *Engine) SetFlagSource(s FlagSource) { e.mu.Lock(); e.flags = s; e.mu.Unlock() }

// SetMessageAssetSource installs the dm module's asset visibility check.
func (e *Engine) SetMessageAssetSource(s MessageAssetSource) {
	e.mu.Lock()
	e.messageAssets = s
	e.mu.Unlock()
}

// SetStorySource installs the stories module's site → story resolution (ADR-0822).
func (e *Engine) SetStorySource(s StorySource) { e.mu.Lock(); e.stories = s; e.mu.Unlock() }

func (e *Engine) storySrc() StorySource {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.stories
}

func (e *Engine) src() (RelationSource, UserStateSource, PrivacySource, FlagSource, MessageAssetSource) {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.relSrc, e.users, e.privacy, e.flags, e.messageAssets
}

// ---------------------------------------------------------------------------------------------------------------
// Per-request cache (P-3.2)
// ---------------------------------------------------------------------------------------------------------------

type cacheKey struct{}

type reqCache struct {
	mu      sync.Mutex
	rel     map[[2]string]Relation
	status  map[string]string
	privacy map[string]PrivacySettings
	flags   map[[2]string]FlagSet
	stories map[string]*StoryState // site id → story (nil: the site has no story)
}

// WithRequestCache enables memoisation of relation/status/privacy/flag lookups for the lifetime of ctx.
func WithRequestCache(ctx context.Context) context.Context {
	return context.WithValue(ctx, cacheKey{}, &reqCache{rel: map[[2]string]Relation{}, status: map[string]string{},
		privacy: map[string]PrivacySettings{}, flags: map[[2]string]FlagSet{}, stories: map[string]*StoryState{}})
}

func cacheOf(ctx context.Context) *reqCache {
	c, _ := ctx.Value(cacheKey{}).(*reqCache)
	return c
}

// Relation resolves the viewer's relation to owner (zero value for anonymous; Self for the owner).
func (e *Engine) Relation(ctx context.Context, viewerID, ownerID string) (Relation, error) {
	if viewerID == "" {
		return Relation{}, nil
	}
	if viewerID == ownerID {
		return Relation{Self: true}, nil
	}
	c := cacheOf(ctx)
	k := [2]string{viewerID, ownerID}
	if c != nil {
		c.mu.Lock()
		r, ok := c.rel[k]
		c.mu.Unlock()
		if ok {
			return r, nil
		}
	}
	rs, _, _, _, _ := e.src()
	if rs == nil {
		return Relation{}, nil
	}
	r, err := rs.Relation(ctx, viewerID, ownerID)
	if err != nil {
		return Relation{}, err
	}
	if c != nil {
		c.mu.Lock()
		c.rel[k] = r
		c.mu.Unlock()
	}
	return r, nil
}

func (e *Engine) relations(ctx context.Context, viewerID string, owners []string) (map[string]Relation, error) {
	out := make(map[string]Relation, len(owners))
	if viewerID == "" {
		for _, o := range owners {
			out[o] = Relation{}
		}
		return out, nil
	}
	var need []string
	c := cacheOf(ctx)
	for _, o := range uniq(owners) {
		if o == viewerID {
			out[o] = Relation{Self: true}
			continue
		}
		if c != nil {
			c.mu.Lock()
			r, ok := c.rel[[2]string{viewerID, o}]
			c.mu.Unlock()
			if ok {
				out[o] = r
				continue
			}
		}
		need = append(need, o)
	}
	rs, _, _, _, _ := e.src()
	if len(need) > 0 && rs != nil {
		m, err := rs.Relations(ctx, viewerID, need)
		if err != nil {
			return nil, err
		}
		for _, o := range need {
			r := m[o]
			out[o] = r
			if c != nil {
				c.mu.Lock()
				c.rel[[2]string{viewerID, o}] = r
				c.mu.Unlock()
			}
		}
	}
	return out, nil
}

func (e *Engine) status(ctx context.Context, userID string) (string, error) {
	c := cacheOf(ctx)
	if c != nil {
		c.mu.Lock()
		s, ok := c.status[userID]
		c.mu.Unlock()
		if ok {
			return s, nil
		}
	}
	_, us, _, _, _ := e.src()
	if us == nil {
		return "active", nil
	}
	s, err := us.Status(ctx, userID)
	if err != nil {
		return "", err
	}
	if c != nil {
		c.mu.Lock()
		c.status[userID] = s
		c.mu.Unlock()
	}
	return s, nil
}

func (e *Engine) statuses(ctx context.Context, ids []string) (map[string]string, error) {
	_, us, _, _, _ := e.src()
	if b, ok := us.(UserStatesSource); ok && len(ids) > 1 {
		m, err := b.Statuses(ctx, uniq(ids))
		if err != nil {
			return nil, err
		}
		if c := cacheOf(ctx); c != nil {
			c.mu.Lock()
			for k, v := range m {
				c.status[k] = v
			}
			c.mu.Unlock()
		}
		return m, nil
	}
	out := map[string]string{}
	for _, id := range uniq(ids) {
		s, err := e.status(ctx, id)
		if err != nil {
			return nil, err
		}
		out[id] = s
	}
	return out, nil
}

func (e *Engine) privacyOf(ctx context.Context, userID string) (PrivacySettings, error) {
	c := cacheOf(ctx)
	if c != nil {
		c.mu.Lock()
		p, ok := c.privacy[userID]
		c.mu.Unlock()
		if ok {
			return p, nil
		}
	}
	_, _, ps, _, _ := e.src()
	if ps == nil {
		return DefaultPrivacy(), nil
	}
	p, err := ps.Get(ctx, userID)
	if err != nil {
		return PrivacySettings{}, err
	}
	if c != nil {
		c.mu.Lock()
		c.privacy[userID] = p
		c.mu.Unlock()
	}
	return p, nil
}

func (e *Engine) flagsOf(ctx context.Context, targetType, id string) (FlagSet, error) {
	_, _, _, fs, _ := e.src()
	if fs == nil || id == "" {
		return FlagSet{}, nil
	}
	c := cacheOf(ctx)
	k := [2]string{targetType, id}
	if c != nil {
		c.mu.Lock()
		f, ok := c.flags[k]
		c.mu.Unlock()
		if ok {
			return f, nil
		}
	}
	f, err := fs.FlagsFor(ctx, targetType, id)
	if err != nil {
		return FlagSet{}, err
	}
	if c != nil {
		c.mu.Lock()
		c.flags[k] = f
		c.mu.Unlock()
	}
	return f, nil
}

func (e *Engine) flagsMany(ctx context.Context, targetType string, ids []string) (map[string]FlagSet, error) {
	_, _, _, fs, _ := e.src()
	if fs == nil {
		return map[string]FlagSet{}, nil
	}
	if b, ok := fs.(FlagsBatchSource); ok {
		c := cacheOf(ctx)
		out := map[string]FlagSet{}
		var need []string
		for _, id := range uniq(ids) {
			if c != nil {
				c.mu.Lock()
				f, ok := c.flags[[2]string{targetType, id}]
				c.mu.Unlock()
				if ok {
					out[id] = f
					continue
				}
			}
			need = append(need, id)
		}
		if len(need) == 0 {
			return out, nil
		}
		m, err := b.FlagsForMany(ctx, targetType, need)
		if err != nil {
			return nil, err
		}
		for _, id := range need {
			out[id] = m[id]
			if c != nil { // absent ids are cached as "no flags" too: later single lookups in the request are free
				c.mu.Lock()
				c.flags[[2]string{targetType, id}] = m[id]
				c.mu.Unlock()
			}
		}
		return out, nil
	}
	out := map[string]FlagSet{}
	for _, id := range uniq(ids) {
		f, err := e.flagsOf(ctx, targetType, id)
		if err != nil {
			return nil, err
		}
		out[id] = f
	}
	return out, nil
}

// storiesFor resolves story-kind sites to their story (request-cached, absent = no story).
func (e *Engine) storiesFor(ctx context.Context, siteIDs []string) (map[string]StoryState, error) {
	out := map[string]StoryState{}
	src := e.storySrc()
	if src == nil || len(siteIDs) == 0 {
		return out, nil
	}
	c := cacheOf(ctx)
	var need []string
	for _, id := range uniq(siteIDs) {
		if c != nil {
			c.mu.Lock()
			st, ok := c.stories[id]
			c.mu.Unlock()
			if ok {
				if st != nil {
					out[id] = *st
				}
				continue
			}
		}
		need = append(need, id)
	}
	if len(need) == 0 {
		return out, nil
	}
	m, err := src.StoriesBySite(ctx, need)
	if err != nil {
		return nil, err
	}
	for _, id := range need {
		st, ok := m[id]
		if ok {
			out[id] = st
		}
		if c != nil {
			c.mu.Lock()
			if ok {
				c.stories[id] = &st
			} else {
				c.stories[id] = nil
			}
			c.mu.Unlock()
		}
	}
	return out, nil
}

// applyStory completes a story-kind SiteRef from its story: id (its own flags), expiry and deletion.
func (e *Engine) applyStory(s SiteRef, st StoryState) SiteRef {
	s.StoryID = st.ID
	if !st.ExpiresAt.IsZero() && !e.now().Before(st.ExpiresAt) {
		s.StoryExpired = true
	}
	if st.Deleted {
		s.Deleted = true
	}
	return s
}

// withStory resolves the story of a story-kind SiteRef built without it (site, page and comment targets, forms,
// feed signals, notifications): the story's expiry, deletion and flags then gate every path to its site
// (ADR-0822). Refs that already carry StoryID are trusted as given.
func (e *Engine) withStory(ctx context.Context, s SiteRef) (SiteRef, error) {
	if s.Kind != "story" || s.StoryID != "" {
		return s, nil
	}
	m, err := e.storiesFor(ctx, []string{s.ID})
	if err != nil {
		return s, err
	}
	if st, ok := m[s.ID]; ok {
		return e.applyStory(s, st), nil
	}
	return s, nil
}

// withStories is the batch form of withStory (order preserved).
func (e *Engine) withStories(ctx context.Context, sites []SiteRef) ([]SiteRef, error) {
	var need []string
	for _, s := range sites {
		if s.Kind == "story" && s.StoryID == "" {
			need = append(need, s.ID)
		}
	}
	if len(need) == 0 {
		return sites, nil
	}
	m, err := e.storiesFor(ctx, need)
	if err != nil {
		return nil, err
	}
	out := make([]SiteRef, len(sites))
	for i, s := range sites {
		if st, ok := m[s.ID]; ok && s.Kind == "story" && s.StoryID == "" {
			s = e.applyStory(s, st)
		}
		out[i] = s
	}
	return out, nil
}

func mergeFlags(a, b FlagSet) FlagSet {
	return FlagSet{Removed: a.Removed || b.Removed, Hidden: a.Hidden || b.Hidden,
		LimitedReach: a.LimitedReach || b.LimitedReach, AgeRestricted: a.AgeRestricted || b.AgeRestricted}
}

// siteFlags returns the serving flags of a site merged with those of its story (story-backed sites, P-3.1).
func (e *Engine) siteFlags(ctx context.Context, s SiteRef) (FlagSet, error) {
	f, err := e.flagsOf(ctx, "site", s.ID)
	if err != nil || s.StoryID == "" {
		return f, err
	}
	sf, err := e.flagsOf(ctx, "story", s.StoryID)
	if err != nil {
		return FlagSet{}, err
	}
	return mergeFlags(f, sf), nil
}

func active(status string) bool { return status == "active" }

func uniq(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s == "" {
			continue
		}
		if _, ok := seen[s]; !ok {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	return out
}

// audience applies the view matrix (data-model.md §5.2) for an already non-blocked viewer.
func audience(visibility string, k Kind) bool {
	switch k {
	case KindBlocked:
		return false
	case KindOwner:
		return true
	}
	switch visibility {
	case "public", "unlisted":
		return true
	case "followers":
		return k == KindFriend || k == KindFollower
	case "friends":
		return k == KindFriend
	}
	return false // private or unknown
}

// whoCan evaluates an everyone|followers|friends|nobody setting for a non-owner viewer. `followers` admits
// followers and friends.
func whoCan(setting string, rel Relation, anonymous bool) bool {
	if rel.Self {
		return true
	}
	if anonymous {
		return false
	}
	switch setting {
	case "everyone":
		return true
	case "followers":
		return rel.Following || rel.Friend
	case "friends":
		return rel.Friend
	}
	return false // nobody
}

// ---------------------------------------------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------------------------------------------

// CanViewProfile implements the profile row of data-model.md §5.5. Being blocked by the owner, or an inactive
// owner, yields ProfileNone (404). A viewer who blocks the owner gets the summary only, so the profile can show
// `relationship.blocking` and offer "unblock" (OpenAPI Relationship.blocking; ADR-0503). All of the blocked user's
// content remains not found for the blocker.
func (e *Engine) CanViewProfile(ctx context.Context, v types.Viewer, ownerID string) (ProfileAccess, error) {
	rel, err := e.Relation(ctx, v.UserID, ownerID)
	if err != nil {
		return ProfileNone, err
	}
	if rel.BlockedBy {
		return ProfileNone, nil
	}
	if rel.Self {
		return ProfileFull, nil
	}
	st, err := e.status(ctx, ownerID)
	if err != nil {
		return ProfileNone, err
	}
	if !active(st) {
		return ProfileNone, nil
	}
	if rel.Blocking {
		return ProfileSummary, nil
	}
	p, err := e.privacyOf(ctx, ownerID)
	if err != nil {
		return ProfileNone, err
	}
	if audience(p.ProfileVisibility, rel.Kind(v.Anonymous())) {
		return ProfileFull, nil
	}
	return ProfileSummary, nil
}

// CanViewFollowLists checks followers_list_visibility (403 privacy_restricted when denied).
func (e *Engine) CanViewFollowLists(ctx context.Context, v types.Viewer, ownerID string) (Decision, error) {
	rel, err := e.Relation(ctx, v.UserID, ownerID)
	if err != nil {
		return Decision{}, err
	}
	if rel.Blocked() {
		return Deny(ReasonNotFound), nil
	}
	if rel.Self {
		return Allow(), nil
	}
	st, err := e.status(ctx, ownerID)
	if err != nil {
		return Decision{}, err
	}
	if !active(st) {
		return Deny(ReasonNotFound), nil
	}
	p, err := e.privacyOf(ctx, ownerID)
	if err != nil {
		return Decision{}, err
	}
	if audience(p.FollowersListVisibility, rel.Kind(v.Anonymous())) {
		return Allow(), nil
	}
	return Deny(ReasonPrivacyRestricted), nil
}

// ---------------------------------------------------------------------------------------------------------------
// Sites and stories
// ---------------------------------------------------------------------------------------------------------------

// CanViewSite implements §5.2 plus the gates of D-5.4.
func (e *Engine) CanViewSite(ctx context.Context, v types.Viewer, s SiteRef) (Decision, error) {
	s, err := e.withStory(ctx, s)
	if err != nil {
		return Decision{}, err
	}
	rel, err := e.Relation(ctx, v.UserID, s.OwnerID)
	if err != nil {
		return Decision{}, err
	}
	return e.viewSite(ctx, v, s, rel, nil, nil)
}

// viewSite evaluates with preloaded status/flags when given (batch paths). Given flags must already include the
// story's (siteFlags), and s must already be story-resolved (withStory): every caller does both.
func (e *Engine) viewSite(ctx context.Context, v types.Viewer, s SiteRef, rel Relation, status *string, flags *FlagSet) (Decision, error) {
	if rel.Blocked() {
		return Deny(ReasonNotFound), nil
	}
	if s.Deleted {
		return Deny(ReasonNotFound), nil // D-7.1: only owner restore endpoints see deleted rows
	}
	if rel.Self {
		return Allow(), nil // the owner sees removed/unpublished/expired content with a notice
	}
	var st string
	if status != nil {
		st = *status
	} else {
		var err error
		if st, err = e.status(ctx, s.OwnerID); err != nil {
			return Decision{}, err
		}
	}
	if !active(st) {
		return Deny(ReasonNotFound), nil
	}
	if s.Removed || s.State != "published" || s.StoryExpired {
		return Deny(ReasonNotFound), nil
	}
	var f FlagSet
	if flags != nil {
		f = *flags
	} else {
		var err error
		if f, err = e.siteFlags(ctx, s); err != nil {
			return Decision{}, err
		}
	}
	if f.Removed || f.Hidden {
		return Deny(ReasonNotFound), nil
	}
	if !audience(s.Visibility, rel.Kind(v.Anonymous())) {
		return Deny(ReasonNotFound), nil
	}
	if f.AgeRestricted && v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	return Allow(), nil
}

// listable applies the listing matrix of §5.3 to a viewable site.
func listable(v types.Viewer, s SiteRef, rel Relation, f FlagSet, surface Surface) bool {
	k := rel.Kind(v.Anonymous())
	muted := rel.MuteSites
	if s.Kind == "story" {
		muted = rel.MuteStories
	}
	switch surface {
	case SurfaceFeed, SurfaceExplore:
		if s.Visibility != "public" || f.LimitedReach {
			return false
		}
		if surface == SurfaceFeed && muted {
			return false
		}
		return true
	case SurfaceHome:
		if muted {
			return false
		}
		switch s.Visibility {
		case "public", "followers", "friends":
			return audience(s.Visibility, k)
		}
		return false
	case SurfaceProfile:
		if k == KindOwner {
			return true
		}
		switch s.Visibility {
		case "public", "followers", "friends":
			return audience(s.Visibility, k)
		}
		return false
	}
	return false
}

// CanListSite reports whether the site may appear on surface for the viewer.
func (e *Engine) CanListSite(ctx context.Context, v types.Viewer, s SiteRef, surface Surface) (bool, error) {
	s, err := e.withStory(ctx, s)
	if err != nil {
		return false, err
	}
	rel, err := e.Relation(ctx, v.UserID, s.OwnerID)
	if err != nil {
		return false, err
	}
	f, err := e.siteFlags(ctx, s)
	if err != nil {
		return false, err
	}
	d, err := e.viewSite(ctx, v, s, rel, nil, &f)
	if err != nil || !d.Allowed {
		return false, err
	}
	return listable(v, s, rel, f, surface), nil
}

// FilterListable is the batch form of CanListSite; order is preserved.
func (e *Engine) FilterListable(ctx context.Context, v types.Viewer, sites []SiteRef, surface Surface) ([]SiteRef, error) {
	if len(sites) == 0 {
		return []SiteRef{}, nil
	}
	resolved, err := e.withStories(ctx, sites)
	if err != nil {
		return nil, err
	}
	owners := make([]string, 0, len(sites))
	siteIDs := make([]string, 0, len(sites))
	var storyIDs []string
	for _, s := range resolved {
		owners = append(owners, s.OwnerID)
		siteIDs = append(siteIDs, s.ID)
		if s.StoryID != "" {
			storyIDs = append(storyIDs, s.StoryID)
		}
	}
	rels, err := e.relations(ctx, v.UserID, owners)
	if err != nil {
		return nil, err
	}
	sts, err := e.statuses(ctx, owners)
	if err != nil {
		return nil, err
	}
	fl, err := e.flagsMany(ctx, "site", siteIDs)
	if err != nil {
		return nil, err
	}
	sfl, err := e.flagsMany(ctx, "story", storyIDs) // a story's own flags, limited_reach included (D-5.6)
	if err != nil {
		return nil, err
	}
	out := make([]SiteRef, 0, len(sites))
	for i, s := range resolved {
		rel := rels[s.OwnerID]
		st := sts[s.OwnerID]
		f := fl[s.ID]
		if s.StoryID != "" {
			f = mergeFlags(f, sfl[s.StoryID])
		}
		d, err := e.viewSite(ctx, v, s, rel, &st, &f)
		if err != nil {
			return nil, err
		}
		if d.Allowed && listable(v, s, rel, f, surface) {
			out = append(out, sites[i]) // the caller's ref, as given
		}
	}
	return out, nil
}

// CanEditSite: owner only (collaborators are future work). Non-owners get 404 so Studio ids do not leak.
func (e *Engine) CanEditSite(_ context.Context, v types.Viewer, s SiteRef) (Decision, error) {
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	if v.UserID != s.OwnerID || s.Deleted {
		return Deny(ReasonNotFound), nil
	}
	return Allow(), nil
}

// CanViewStory adds the expiry gate (D-6.2) to CanViewSite; the owner keeps access through the archive.
func (e *Engine) CanViewStory(ctx context.Context, v types.Viewer, s SiteRef, expiresAt time.Time) (Decision, error) {
	if !expiresAt.IsZero() && !e.now().Before(expiresAt) {
		s.StoryExpired = true
	}
	return e.CanViewSite(ctx, v, s)
}

// CanViewStoryViewers: owner only (404 otherwise).
func (e *Engine) CanViewStoryViewers(_ context.Context, v types.Viewer, storyOwnerID string) (Decision, error) {
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	if v.UserID != storyOwnerID {
		return Deny(ReasonNotFound), nil
	}
	return Allow(), nil
}

// ---------------------------------------------------------------------------------------------------------------
// Engagement
// ---------------------------------------------------------------------------------------------------------------

func (e *Engine) viewTarget(ctx context.Context, v types.Viewer, t TargetRef) (Decision, Relation, error) {
	site, err := e.withStory(ctx, t.Site)
	if err != nil {
		return Decision{}, Relation{}, err
	}
	t.Site = site
	rel, err := e.Relation(ctx, v.UserID, t.Site.OwnerID)
	if err != nil {
		return Decision{}, rel, err
	}
	d, err := e.viewSite(ctx, v, t.Site, rel, nil, nil)
	if err != nil || !d.Allowed {
		return d, rel, err
	}
	if t.Type != "" && t.Type != "site" && t.ID != "" {
		f, err := e.flagsOf(ctx, t.Type, t.ID)
		if err != nil {
			return Decision{}, rel, err
		}
		if (f.Removed || f.Hidden) && !rel.Self {
			return Deny(ReasonNotFound), rel, nil
		}
	}
	return Allow(), rel, nil
}

// CanComment: view access, authenticated, comments_enabled, then the owner's who_can_comment.
func (e *Engine) CanComment(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error) {
	d, rel, err := e.viewTarget(ctx, v, t)
	if err != nil || !d.Allowed {
		return d, err
	}
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	if rel.Self {
		return Allow(), nil
	}
	if !t.Site.CommentsEnabled {
		return Deny(ReasonForbidden), nil
	}
	p, err := e.privacyOf(ctx, t.Site.OwnerID)
	if err != nil {
		return Decision{}, err
	}
	if !whoCan(p.WhoCanComment, rel, false) {
		return Deny(ReasonPrivacyRestricted), nil
	}
	return Allow(), nil
}

// CanReact: view access, authenticated, reactions_enabled.
func (e *Engine) CanReact(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error) {
	d, rel, err := e.viewTarget(ctx, v, t)
	if err != nil || !d.Allowed {
		return d, err
	}
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	if !rel.Self && !t.Site.ReactionsEnabled {
		return Deny(ReasonForbidden), nil
	}
	return Allow(), nil
}

// CanBookmark: view access and authenticated.
func (e *Engine) CanBookmark(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error) {
	d, _, err := e.viewTarget(ctx, v, t)
	if err != nil || !d.Allowed {
		return d, err
	}
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	return Allow(), nil
}

// CanModerateComment: the author, the site owner or a moderator.
func (e *Engine) CanModerateComment(_ context.Context, v types.Viewer, siteOwnerID, authorID string) (Decision, error) {
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	if v.UserID == siteOwnerID || (authorID != "" && v.UserID == authorID) || v.HasRole(types.RoleModerator) {
		return Allow(), nil
	}
	return Deny(ReasonForbidden), nil
}

// ---------------------------------------------------------------------------------------------------------------
// Social actions
// ---------------------------------------------------------------------------------------------------------------

// targetGate: authenticated, not self, viewer-blocks ⇒ blocked, target-blocks ⇒ not_found, inactive ⇒ not_found.
func (e *Engine) targetGate(ctx context.Context, v types.Viewer, targetID string) (Decision, Relation, error) {
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), Relation{}, nil
	}
	if v.UserID == targetID {
		return Deny(ReasonConflict), Relation{Self: true}, nil
	}
	rel, err := e.Relation(ctx, v.UserID, targetID)
	if err != nil {
		return Decision{}, rel, err
	}
	if rel.BlockedBy {
		return Deny(ReasonNotFound), rel, nil
	}
	st, err := e.status(ctx, targetID)
	if err != nil {
		return Decision{}, rel, err
	}
	if !active(st) {
		return Deny(ReasonNotFound), rel, nil
	}
	if rel.Blocking {
		return Deny(ReasonBlocked), rel, nil
	}
	return Allow(), rel, nil
}

// CanFollow: authenticated, not self (409 conflict), no block. No approval flow in v1.
func (e *Engine) CanFollow(ctx context.Context, v types.Viewer, targetID string) (Decision, error) {
	d, _, err := e.targetGate(ctx, v, targetID)
	return d, err
}

// CanFriendRequest: as CanFollow, then the target's who_can_friend_request (`followers` = the viewer follows).
func (e *Engine) CanFriendRequest(ctx context.Context, v types.Viewer, targetID string) (Decision, error) {
	d, rel, err := e.targetGate(ctx, v, targetID)
	if err != nil || !d.Allowed {
		return d, err
	}
	p, err := e.privacyOf(ctx, targetID)
	if err != nil {
		return Decision{}, err
	}
	switch p.WhoCanFriendRequest {
	case "everyone":
		return Allow(), nil
	case "followers":
		if rel.Following || rel.Friend {
			return Allow(), nil
		}
	}
	return Deny(ReasonPrivacyRestricted), nil
}

// CanDM returns direct/request/deny. On deny the error is the API error to return: `blocked` when the sender blocks
// the recipient, `not_found` when the recipient blocks the sender or is inactive, `privacy_restricted` when
// who_can_dm is `nobody` and no active conversation exists. Infrastructure failures are returned as plain errors.
func (e *Engine) CanDM(ctx context.Context, senderID, recipientID string, existingActive bool) (DMMode, error) {
	if senderID == "" {
		return DMDeny, httpx.ErrUnauthenticated()
	}
	if senderID == recipientID {
		return DMDeny, httpx.ErrConflict("You cannot message yourself.")
	}
	rel, err := e.Relation(ctx, senderID, recipientID)
	if err != nil {
		return DMDeny, err
	}
	if rel.BlockedBy {
		return DMDeny, httpx.ErrNotFound()
	}
	st, err := e.status(ctx, recipientID)
	if err != nil {
		return DMDeny, err
	}
	if !active(st) {
		return DMDeny, httpx.ErrNotFound()
	}
	if rel.Blocking {
		return DMDeny, httpx.ErrBlocked()
	}
	if existingActive {
		return DMDirect, nil
	}
	p, err := e.privacyOf(ctx, recipientID)
	if err != nil {
		return DMDeny, err
	}
	switch p.WhoCanDM {
	case "everyone":
		return DMDirect, nil
	case "followers":
		if rel.Following || rel.Friend {
			return DMDirect, nil
		}
		return DMRequest, nil
	case "friends":
		if rel.Friend {
			return DMDirect, nil
		}
		return DMRequest, nil
	}
	return DMDeny, httpx.ErrPrivacyRestricted()
}

// ---------------------------------------------------------------------------------------------------------------
// Guestbooks
// ---------------------------------------------------------------------------------------------------------------

// CanSignGuestbook: authenticated, no block, owner active, site view access for site guestbooks, moderation ≠
// closed, both who-can settings (the stricter wins), private entries only when allowed.
func (e *Engine) CanSignGuestbook(ctx context.Context, v types.Viewer, g GuestbookRef, private bool) (Decision, error) {
	rel, err := e.Relation(ctx, v.UserID, g.OwnerID)
	if err != nil {
		return Decision{}, err
	}
	if rel.Blocked() {
		return Deny(ReasonNotFound), nil
	}
	if g.Site != nil {
		site, err := e.withStory(ctx, *g.Site)
		if err != nil {
			return Decision{}, err
		}
		d, err := e.viewSite(ctx, v, site, rel, nil, nil)
		if err != nil || !d.Allowed {
			return d, err
		}
	} else if !rel.Self {
		st, err := e.status(ctx, g.OwnerID)
		if err != nil {
			return Decision{}, err
		}
		if !active(st) {
			return Deny(ReasonNotFound), nil
		}
	}
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	if g.Moderation == "closed" {
		return Deny(ReasonClosed), nil
	}
	if private && !g.AllowPrivate {
		return Deny(ReasonClosed), nil
	}
	if rel.Self {
		return Allow(), nil
	}
	p, err := e.privacyOf(ctx, g.OwnerID)
	if err != nil {
		return Decision{}, err
	}
	if !whoCan(g.WhoCanSign, rel, false) || !whoCan(p.WhoCanSignGuestbook, rel, false) {
		return Deny(ReasonPrivacyRestricted), nil
	}
	return Allow(), nil
}

// CanViewGuestbookEntry: entries by blocked or inactive authors are hidden; private and non-approved entries are
// readable only by their author and the guestbook owner (data-model.md §4.8).
func (e *Engine) CanViewGuestbookEntry(ctx context.Context, v types.Viewer, g GuestbookRef, authorID, visibility, status string) (bool, error) {
	if v.UserID != "" && v.UserID == g.OwnerID {
		if authorID == v.UserID {
			return true, nil
		}
		rel, err := e.Relation(ctx, v.UserID, authorID)
		if err != nil {
			return false, err
		}
		return !rel.Blocked(), nil
	}
	if v.UserID != "" && v.UserID == authorID {
		rel, err := e.Relation(ctx, v.UserID, g.OwnerID)
		if err != nil {
			return false, err
		}
		return !rel.Blocked(), nil
	}
	for _, other := range uniq([]string{g.OwnerID, authorID}) {
		rel, err := e.Relation(ctx, v.UserID, other)
		if err != nil {
			return false, err
		}
		if rel.Blocked() {
			return false, nil
		}
	}
	// Third parties do not see entries whose author and owner block each other either (ADR-0602 §5 refinement,
	// A10): a block takes the blocked user's words off the blocker's guestbook for everyone, as it does for the pair.
	if authorID != g.OwnerID {
		rel, err := e.Relation(ctx, g.OwnerID, authorID)
		if err != nil {
			return false, err
		}
		if rel.Blocked() {
			return false, nil
		}
	}
	st, err := e.status(ctx, authorID)
	if err != nil {
		return false, err
	}
	if !active(st) {
		return false, nil
	}
	return visibility == "public" && status == "approved", nil
}

// ---------------------------------------------------------------------------------------------------------------
// Assets, collections, commerce, admin
// ---------------------------------------------------------------------------------------------------------------

// CanViewAsset implements data-model.md §5.6.
func (e *Engine) CanViewAsset(ctx context.Context, v types.Viewer, a AssetRef) (Decision, error) {
	if v.UserID != "" && v.UserID == a.OwnerID {
		return Allow(), nil
	}
	if d, err := e.flagGate(ctx, "asset", a.ID); err != nil || !d.Allowed {
		return d, err
	}
	if a.Scope == "public" {
		// Public only while the owner is: a suspended, deactivated or deleting account's avatar, cover and
		// product images are withdrawn. Blocks are not applied to the bytes (§5.6: known URLs are served by the
		// public path); media's getAsset applies them to the metadata, which names the owner.
		st, err := e.status(ctx, a.OwnerID)
		if err != nil {
			return Decision{}, err
		}
		if !active(st) {
			return Deny(ReasonNotFound), nil
		}
		return Allow(), nil
	}
	switch a.Scope {
	case "site":
		if a.Site == nil || !a.InPublishedManifest {
			return Deny(ReasonNotFound), nil
		}
		d, err := e.CanViewSite(ctx, v, *a.Site)
		if err != nil {
			return Decision{}, err
		}
		if !d.Allowed {
			return Deny(ReasonNotFound), nil
		}
		return Allow(), nil
	case "message":
		_, _, _, _, ma := e.src()
		if ma == nil || v.Anonymous() {
			return Deny(ReasonNotFound), nil
		}
		ok, err := ma.AssetVisibleTo(ctx, a.ID, v.UserID)
		if err != nil {
			return Decision{}, err
		}
		if !ok {
			return Deny(ReasonNotFound), nil
		}
		return Allow(), nil
	}
	return Deny(ReasonNotFound), nil // private
}

// CanViewCollection applies the view matrix to a collection's own visibility.
func (e *Engine) CanViewCollection(ctx context.Context, v types.Viewer, c CollectionRef) (Decision, error) {
	rel, err := e.Relation(ctx, v.UserID, c.OwnerID)
	if err != nil {
		return Decision{}, err
	}
	if rel.Blocked() {
		return Deny(ReasonNotFound), nil
	}
	if rel.Self {
		return Allow(), nil
	}
	st, err := e.status(ctx, c.OwnerID)
	if err != nil {
		return Decision{}, err
	}
	if !active(st) || !audience(c.Visibility, rel.Kind(v.Anonymous())) {
		return Deny(ReasonNotFound), nil
	}
	return e.flagGate(ctx, "collection", c.ID)
}

// flagGate denies (not found) a target carrying the `removed` or `hidden` moderation flag. Callers exempt the owner.
func (e *Engine) flagGate(ctx context.Context, targetType, id string) (Decision, error) {
	f, err := e.flagsOf(ctx, targetType, id)
	if err != nil {
		return Decision{}, err
	}
	if f.Removed || f.Hidden {
		return Deny(ReasonNotFound), nil
	}
	return Allow(), nil
}

// CanViewContent: the owner always (removed content stays visible to its owner with a notice, P-3.1); everyone else
// is denied while the target carries `removed` or `hidden`.
func (e *Engine) CanViewContent(ctx context.Context, v types.Viewer, targetType, targetID, ownerID string) (Decision, error) {
	if v.UserID != "" && v.UserID == ownerID {
		return Allow(), nil
	}
	return e.flagGate(ctx, targetType, targetID)
}

// HiddenContent is the batch form of CanViewContent (one flag query for the page).
func (e *Engine) HiddenContent(ctx context.Context, v types.Viewer, targetType string, owners map[string]string) (map[string]bool, error) {
	out := map[string]bool{}
	var idList []string
	for id, owner := range owners {
		if v.UserID == "" || v.UserID != owner {
			idList = append(idList, id)
		}
	}
	if len(idList) == 0 {
		return out, nil
	}
	fl, err := e.flagsMany(ctx, targetType, idList)
	if err != nil {
		return nil, err
	}
	for _, id := range idList {
		if f := fl[id]; f.Removed || f.Hidden {
			out[id] = true
		}
	}
	return out, nil
}

// UnlistedContent: the owner is exempt from removed/hidden (as in HiddenContent); `limited_reach` keeps the content
// off Feed and Explore for everyone, the owner included, like a limited site (listable, §5.3).
func (e *Engine) UnlistedContent(ctx context.Context, v types.Viewer, targetType string, owners map[string]string, surface Surface) (map[string]bool, error) {
	out := map[string]bool{}
	if len(owners) == 0 {
		return out, nil
	}
	idList := make([]string, 0, len(owners))
	for id := range owners {
		idList = append(idList, id)
	}
	fl, err := e.flagsMany(ctx, targetType, idList)
	if err != nil {
		return nil, err
	}
	reach := surface == SurfaceFeed || surface == SurfaceExplore
	for id, owner := range owners {
		f := fl[id]
		own := v.UserID != "" && v.UserID == owner
		if ((f.Removed || f.Hidden) && !own) || (reach && f.LimitedReach) {
			out[id] = true
		}
	}
	return out, nil
}

// CanTransact: authenticated, no block, seller active. Business rules (accepts_orders, stock) are the business
// module's.
func (e *Engine) CanTransact(ctx context.Context, v types.Viewer, sellerID string) (Decision, error) {
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	if v.UserID == sellerID {
		return Allow(), nil
	}
	d, _, err := e.targetGate(ctx, v, sellerID)
	return d, err
}

// CanAdmin checks a staff role ("moderator" is implied by "admin").
func (e *Engine) CanAdmin(_ context.Context, v types.Viewer, role string) (Decision, error) {
	if v.Anonymous() {
		return Deny(ReasonUnauthenticated), nil
	}
	if v.HasRole(role) {
		return Allow(), nil
	}
	return Deny(ReasonForbidden), nil
}

// VisibleUserIDs drops users blocked in either direction and inactive users; on home/feed it also drops muted users.
func (e *Engine) VisibleUserIDs(ctx context.Context, v types.Viewer, ids []string, surface Surface) (map[string]bool, error) {
	out := make(map[string]bool, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	rels, err := e.relations(ctx, v.UserID, ids)
	if err != nil {
		return nil, err
	}
	sts, err := e.statuses(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, id := range uniq(ids) {
		r := rels[id]
		ok := !r.Blocked() && (r.Self || active(sts[id]))
		if ok && (surface == SurfaceHome || surface == SurfaceFeed) && (r.MuteSites || r.MuteStories) {
			ok = false
		}
		out[id] = ok
	}
	return out, nil
}
