package policy

import (
	"context"
	"fmt"
	"testing"
	"time"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
)

// ---------------------------------------------------------------------------------------------------------------
// Fake sources
// ---------------------------------------------------------------------------------------------------------------

type fakeWorld struct {
	rel     map[[2]string]Relation
	status  map[string]string
	privacy map[string]PrivacySettings
	flags   map[[2]string]FlagSet
	msgVis  map[[2]string]bool
	calls   int
}

func newWorld() *fakeWorld {
	return &fakeWorld{rel: map[[2]string]Relation{}, status: map[string]string{}, privacy: map[string]PrivacySettings{},
		flags: map[[2]string]FlagSet{}, msgVis: map[[2]string]bool{}}
}

func (w *fakeWorld) Relation(_ context.Context, v, o string) (Relation, error) {
	w.calls++
	return w.rel[[2]string{v, o}], nil
}
func (w *fakeWorld) Relations(ctx context.Context, v string, os []string) (map[string]Relation, error) {
	out := map[string]Relation{}
	for _, o := range os {
		out[o], _ = w.Relation(ctx, v, o)
	}
	return out, nil
}
func (w *fakeWorld) Status(_ context.Context, id string) (string, error) {
	if s, ok := w.status[id]; ok {
		return s, nil
	}
	return "active", nil
}
func (w *fakeWorld) Get(_ context.Context, id string) (PrivacySettings, error) {
	if p, ok := w.privacy[id]; ok {
		return p, nil
	}
	return DefaultPrivacy(), nil
}
func (w *fakeWorld) FlagsFor(_ context.Context, t, id string) (FlagSet, error) {
	return w.flags[[2]string{t, id}], nil
}
func (w *fakeWorld) AssetVisibleTo(_ context.Context, a, v string) (bool, error) {
	return w.msgVis[[2]string{a, v}], nil
}

const (
	owner    = "usr_OWNER00000000000000000000"
	viewerID = "usr_VIEWER0000000000000000000"
)

// viewer kinds of data-model.md §5.1 (+ both block directions).
var viewerKinds = []string{"owner", "friend", "follower", "other", "anonymous", "blocking", "blocked_by"}

func setup(kind string) (*fakeWorld, *Engine, types.Viewer) {
	w := newWorld()
	e := New(w, w, w, w, func() time.Time { return time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC) })
	e.SetMessageAssetSource(w)
	v := types.Viewer{UserID: viewerID}
	k := [2]string{viewerID, owner}
	switch kind {
	case "owner":
		v.UserID = owner
	case "friend":
		w.rel[k] = Relation{Friend: true, Following: true, FollowedBy: true}
	case "follower":
		w.rel[k] = Relation{Following: true}
	case "other":
	case "anonymous":
		v = types.Viewer{}
	case "blocking":
		w.rel[k] = Relation{Blocking: true}
	case "blocked_by":
		w.rel[k] = Relation{BlockedBy: true, Following: true}
	}
	return w, e, v
}

func site(vis string) SiteRef {
	return SiteRef{ID: "sit_S0000000000000000000000000", OwnerID: owner, Visibility: vis, State: "published",
		Kind: "page", CommentsEnabled: true, ReactionsEnabled: true}
}

var ctx = context.Background()

func codeOf(d Decision) string {
	if d.Allowed {
		return "ok"
	}
	if e := httpx.AsError(d.Err()); e != nil {
		return e.Code
	}
	return "?"
}

// ---------------------------------------------------------------------------------------------------------------
// §5.2 view access by visibility (sites; pages and stories share the same rule)
// ---------------------------------------------------------------------------------------------------------------

func TestMatrixViewSite(t *testing.T) {
	// want[visibility][viewer kind] — ❌ is always 404 (D-5.3), blocked in either direction is 404 (D-5.2).
	want := map[string]map[string]string{
		"public":    {"owner": "ok", "friend": "ok", "follower": "ok", "other": "ok", "anonymous": "ok", "blocking": "not_found", "blocked_by": "not_found"},
		"unlisted":  {"owner": "ok", "friend": "ok", "follower": "ok", "other": "ok", "anonymous": "ok", "blocking": "not_found", "blocked_by": "not_found"},
		"followers": {"owner": "ok", "friend": "ok", "follower": "ok", "other": "not_found", "anonymous": "not_found", "blocking": "not_found", "blocked_by": "not_found"},
		"friends":   {"owner": "ok", "friend": "ok", "follower": "not_found", "other": "not_found", "anonymous": "not_found", "blocking": "not_found", "blocked_by": "not_found"},
		"private":   {"owner": "ok", "friend": "not_found", "follower": "not_found", "other": "not_found", "anonymous": "not_found", "blocking": "not_found", "blocked_by": "not_found"},
	}
	for vis, row := range want {
		for _, kind := range viewerKinds {
			t.Run(vis+"/"+kind, func(t *testing.T) {
				_, e, v := setup(kind)
				d, err := e.CanViewSite(ctx, v, site(vis))
				if err != nil {
					t.Fatal(err)
				}
				if got := codeOf(d); got != row[kind] {
					t.Fatalf("CanViewSite(%s, %s) = %s, want %s", vis, kind, got, row[kind])
				}
				// Collections use the same matrix with their own visibility.
				dc, _ := e.CanViewCollection(ctx, v, CollectionRef{ID: "col_X", OwnerID: owner, Visibility: vis})
				if got := codeOf(dc); got != row[kind] {
					t.Fatalf("CanViewCollection(%s, %s) = %s, want %s", vis, kind, got, row[kind])
				}
				// Stories: the backing site's visibility, plus expiry.
				ds, _ := e.CanViewStory(ctx, v, site(vis), e.now().Add(time.Hour))
				if got := codeOf(ds); got != row[kind] {
					t.Fatalf("CanViewStory(%s, %s) = %s, want %s", vis, kind, got, row[kind])
				}
			})
		}
	}
}

// D-5.4 gates: each yields 404 for non-owners; the owner still sees the content (with a notice) except soft delete.
func TestMatrixViewGates(t *testing.T) {
	type gate struct {
		name  string
		apply func(w *fakeWorld, s *SiteRef)
		owner string // owner's outcome
	}
	gates := []gate{
		{"deleted", func(_ *fakeWorld, s *SiteRef) { s.Deleted = true }, "not_found"},
		{"removed", func(_ *fakeWorld, s *SiteRef) { s.Removed = true }, "ok"},
		{"draft", func(_ *fakeWorld, s *SiteRef) { s.State = "draft" }, "ok"},
		{"unpublished", func(_ *fakeWorld, s *SiteRef) { s.State = "unpublished" }, "ok"},
		{"story_expired", func(_ *fakeWorld, s *SiteRef) { s.StoryExpired = true }, "ok"},
		{"flag_removed", func(w *fakeWorld, s *SiteRef) { w.flags[[2]string{"site", s.ID}] = FlagSet{Removed: true} }, "ok"},
		{"flag_hidden", func(w *fakeWorld, s *SiteRef) { w.flags[[2]string{"site", s.ID}] = FlagSet{Hidden: true} }, "ok"},
		{"owner_suspended", func(w *fakeWorld, _ *SiteRef) { w.status[owner] = "suspended" }, "ok"},
		{"owner_deactivated", func(w *fakeWorld, _ *SiteRef) { w.status[owner] = "deactivated" }, "ok"},
		{"owner_pending_deletion", func(w *fakeWorld, _ *SiteRef) { w.status[owner] = "pending_deletion" }, "ok"},
		{"owner_unknown", func(w *fakeWorld, _ *SiteRef) { w.status[owner] = "" }, "ok"},
	}
	for _, g := range gates {
		for _, kind := range viewerKinds {
			t.Run(g.name+"/"+kind, func(t *testing.T) {
				w, e, v := setup(kind)
				s := site("public")
				g.apply(w, &s)
				d, err := e.CanViewSite(ctx, v, s)
				if err != nil {
					t.Fatal(err)
				}
				want := "not_found"
				if kind == "owner" {
					want = g.owner
				}
				if got := codeOf(d); got != want {
					t.Fatalf("gate %s for %s = %s, want %s", g.name, kind, got, want)
				}
			})
		}
	}
	t.Run("age_restricted", func(t *testing.T) {
		for _, kind := range viewerKinds {
			w, e, v := setup(kind)
			s := site("public")
			w.flags[[2]string{"site", s.ID}] = FlagSet{AgeRestricted: true}
			d, _ := e.CanViewSite(ctx, v, s)
			want := map[string]string{"owner": "ok", "friend": "ok", "follower": "ok", "other": "ok",
				"anonymous": "unauthenticated", "blocking": "not_found", "blocked_by": "not_found"}[kind]
			if got := codeOf(d); got != want {
				t.Fatalf("age_restricted for %s = %s, want %s", kind, got, want)
			}
		}
	})
	t.Run("story_expiry_by_time", func(t *testing.T) {
		_, e, v := setup("friend")
		d, _ := e.CanViewStory(ctx, v, site("public"), e.now()) // now >= expires_at
		if codeOf(d) != "not_found" {
			t.Fatalf("expired story visible: %s", codeOf(d))
		}
		_, e, v = setup("owner")
		d, _ = e.CanViewStory(ctx, v, site("public"), e.now().Add(-time.Hour))
		if !d.Allowed {
			t.Fatal("owner lost archive access")
		}
	})
}

// ---------------------------------------------------------------------------------------------------------------
// §5.3 listing surfaces (+ D-5.6 limited reach, D-5.8 mutes)
// ---------------------------------------------------------------------------------------------------------------

func TestMatrixListing(t *testing.T) {
	// For eligible viewers (those with view access); everyone else is never listed.
	listed := map[Surface]map[string]func(kind string) bool{
		SurfaceFeed: {
			"public": func(string) bool { return true }, "unlisted": never, "followers": never, "friends": never, "private": never},
		SurfaceExplore: {
			"public": func(string) bool { return true }, "unlisted": never, "followers": never, "friends": never, "private": never},
		SurfaceHome: {
			"public":    func(string) bool { return true },
			"unlisted":  never,
			"followers": func(k string) bool { return k == "owner" || k == "friend" || k == "follower" },
			"friends":   func(k string) bool { return k == "owner" || k == "friend" },
			"private":   never},
		SurfaceProfile: {
			"public":    func(string) bool { return true },
			"unlisted":  func(k string) bool { return k == "owner" },
			"followers": func(k string) bool { return k == "owner" || k == "friend" || k == "follower" },
			"friends":   func(k string) bool { return k == "owner" || k == "friend" },
			"private":   func(k string) bool { return k == "owner" }},
	}
	for surface, rows := range listed {
		for vis, rule := range rows {
			for _, kind := range viewerKinds {
				t.Run(fmt.Sprintf("%s/%s/%s", surface, vis, kind), func(t *testing.T) {
					_, e, v := setup(kind)
					s := site(vis)
					got, err := e.CanListSite(ctx, v, s, surface)
					if err != nil {
						t.Fatal(err)
					}
					want := rule(kind) && kind != "blocking" && kind != "blocked_by"
					if got != want {
						t.Fatalf("CanListSite = %v, want %v", got, want)
					}
					batch, _ := e.FilterListable(ctx, v, []SiteRef{s}, surface)
					if (len(batch) == 1) != want {
						t.Fatalf("FilterListable disagrees with CanListSite (%d)", len(batch))
					}
				})
			}
		}
	}
	t.Run("limited_reach", func(t *testing.T) {
		for _, surface := range []Surface{SurfaceFeed, SurfaceExplore, SurfaceHome, SurfaceProfile} {
			w, e, v := setup("follower")
			s := site("public")
			w.flags[[2]string{"site", s.ID}] = FlagSet{LimitedReach: true}
			got, _ := e.CanListSite(ctx, v, s, surface)
			want := surface == SurfaceHome || surface == SurfaceProfile
			if got != want {
				t.Fatalf("limited_reach on %s = %v, want %v", surface, got, want)
			}
		}
	})
	t.Run("mutes", func(t *testing.T) {
		for _, surface := range []Surface{SurfaceFeed, SurfaceExplore, SurfaceHome, SurfaceProfile} {
			for _, kindOfSite := range []string{"page", "story"} {
				w, e, v := setup("follower")
				w.rel[[2]string{viewerID, owner}] = Relation{Following: true, MuteSites: kindOfSite == "page",
					MuteStories: kindOfSite == "story"}
				s := site("public")
				s.Kind = kindOfSite
				got, _ := e.CanListSite(ctx, v, s, surface)
				want := surface == SurfaceExplore || surface == SurfaceProfile // mutes only affect home, feed, ring
				if got != want {
					t.Fatalf("muted %s on %s = %v, want %v", kindOfSite, surface, got, want)
				}
				// Direct access is unaffected by mutes.
				if d, _ := e.CanViewSite(ctx, v, s); !d.Allowed {
					t.Fatal("mute blocked direct access")
				}
			}
		}
	})
	t.Run("filter_preserves_order_and_batches", func(t *testing.T) {
		w, e, v := setup("other")
		a, b, c := site("public"), site("private"), site("public")
		a.ID, b.ID, c.ID = "sit_A", "sit_B", "sit_C"
		c.OwnerID = "usr_OTHERBLOCKER0000000000000"
		w.rel[[2]string{viewerID, c.OwnerID}] = Relation{BlockedBy: true}
		out, _ := e.FilterListable(ctx, v, []SiteRef{a, b, c}, SurfaceExplore)
		if len(out) != 1 || out[0].ID != "sit_A" {
			t.Fatalf("got %+v", out)
		}
	})
}

func never(string) bool { return false }

// ---------------------------------------------------------------------------------------------------------------
// §5.5 action permissions
// ---------------------------------------------------------------------------------------------------------------

func TestMatrixComment(t *testing.T) {
	// who_can_comment × viewer kind on a public site.
	want := map[string]map[string]string{
		"everyone":  {"owner": "ok", "friend": "ok", "follower": "ok", "other": "ok", "anonymous": "unauthenticated", "blocking": "not_found", "blocked_by": "not_found"},
		"followers": {"owner": "ok", "friend": "ok", "follower": "ok", "other": "privacy_restricted", "anonymous": "unauthenticated", "blocking": "not_found", "blocked_by": "not_found"},
		"friends":   {"owner": "ok", "friend": "ok", "follower": "privacy_restricted", "other": "privacy_restricted", "anonymous": "unauthenticated", "blocking": "not_found", "blocked_by": "not_found"},
		"nobody":    {"owner": "ok", "friend": "privacy_restricted", "follower": "privacy_restricted", "other": "privacy_restricted", "anonymous": "unauthenticated", "blocking": "not_found", "blocked_by": "not_found"},
	}
	for setting, row := range want {
		for _, kind := range viewerKinds {
			t.Run(setting+"/"+kind, func(t *testing.T) {
				w, e, v := setup(kind)
				p := DefaultPrivacy()
				p.WhoCanComment = setting
				w.privacy[owner] = p
				d, _ := e.CanComment(ctx, v, TargetRef{Site: site("public"), Type: "site", ID: site("public").ID})
				if got := codeOf(d); got != row[kind] {
					t.Fatalf("got %s want %s", got, row[kind])
				}
			})
		}
	}
	t.Run("view_access_first", func(t *testing.T) {
		_, e, v := setup("follower")
		d, _ := e.CanComment(ctx, v, TargetRef{Site: site("friends"), Type: "site"})
		if codeOf(d) != "not_found" {
			t.Fatalf("got %s", codeOf(d))
		}
	})
	t.Run("comments_disabled", func(t *testing.T) {
		for _, kind := range []string{"owner", "friend", "other"} {
			_, e, v := setup(kind)
			s := site("public")
			s.CommentsEnabled = false
			d, _ := e.CanComment(ctx, v, TargetRef{Site: s, Type: "site"})
			want := "forbidden"
			if kind == "owner" {
				want = "ok"
			}
			if codeOf(d) != want {
				t.Fatalf("%s: got %s want %s", kind, codeOf(d), want)
			}
		}
	})
	t.Run("hidden_target", func(t *testing.T) {
		w, e, v := setup("friend")
		w.flags[[2]string{"page", "pag_P"}] = FlagSet{Hidden: true}
		d, _ := e.CanComment(ctx, v, TargetRef{Site: site("public"), Type: "page", ID: "pag_P"})
		if codeOf(d) != "not_found" {
			t.Fatalf("got %s", codeOf(d))
		}
	})
}

func TestMatrixReactBookmark(t *testing.T) {
	for _, kind := range viewerKinds {
		t.Run(kind, func(t *testing.T) {
			_, e, v := setup(kind)
			tg := TargetRef{Site: site("public"), Type: "site"}
			want := map[string]string{"owner": "ok", "friend": "ok", "follower": "ok", "other": "ok",
				"anonymous": "unauthenticated", "blocking": "not_found", "blocked_by": "not_found"}[kind]
			d, _ := e.CanReact(ctx, v, tg)
			if codeOf(d) != want {
				t.Fatalf("react: %s want %s", codeOf(d), want)
			}
			d, _ = e.CanBookmark(ctx, v, tg)
			if codeOf(d) != want {
				t.Fatalf("bookmark: %s want %s", codeOf(d), want)
			}
			tg.Site.ReactionsEnabled = false
			d, _ = e.CanReact(ctx, v, tg)
			wantOff := want
			if want == "ok" && kind != "owner" {
				wantOff = "forbidden"
			}
			if codeOf(d) != wantOff {
				t.Fatalf("react disabled: %s want %s", codeOf(d), wantOff)
			}
		})
	}
}

func TestMatrixModerateComment(t *testing.T) {
	e := New(nil, nil, nil, nil, nil)
	author := "usr_AUTHOR"
	cases := []struct {
		v    types.Viewer
		want string
	}{
		{types.Viewer{}, "unauthenticated"},
		{types.Viewer{UserID: author}, "ok"},
		{types.Viewer{UserID: owner}, "ok"},
		{types.Viewer{UserID: "usr_X", Roles: []string{"moderator"}}, "ok"},
		{types.Viewer{UserID: "usr_X", Roles: []string{"admin"}}, "ok"},
		{types.Viewer{UserID: "usr_X"}, "forbidden"},
	}
	for _, c := range cases {
		d, _ := e.CanModerateComment(ctx, c.v, owner, author)
		if codeOf(d) != c.want {
			t.Fatalf("%+v: got %s want %s", c.v, codeOf(d), c.want)
		}
	}
}

func TestMatrixFollowAndFriendRequest(t *testing.T) {
	follow := map[string]string{"owner": "conflict", "friend": "ok", "follower": "ok", "other": "ok",
		"anonymous": "unauthenticated", "blocking": "blocked", "blocked_by": "not_found"}
	for _, kind := range viewerKinds {
		_, e, v := setup(kind)
		d, _ := e.CanFollow(ctx, v, owner)
		if codeOf(d) != follow[kind] {
			t.Fatalf("follow %s: %s want %s", kind, codeOf(d), follow[kind])
		}
	}
	t.Run("inactive_target", func(t *testing.T) {
		w, e, v := setup("other")
		w.status[owner] = "suspended"
		d, _ := e.CanFollow(ctx, v, owner)
		if codeOf(d) != "not_found" {
			t.Fatal(codeOf(d))
		}
	})
	fr := map[string]map[string]string{
		"everyone":  {"owner": "conflict", "friend": "ok", "follower": "ok", "other": "ok", "anonymous": "unauthenticated", "blocking": "blocked", "blocked_by": "not_found"},
		"followers": {"owner": "conflict", "friend": "ok", "follower": "ok", "other": "privacy_restricted", "anonymous": "unauthenticated", "blocking": "blocked", "blocked_by": "not_found"},
		"nobody":    {"owner": "conflict", "friend": "privacy_restricted", "follower": "privacy_restricted", "other": "privacy_restricted", "anonymous": "unauthenticated", "blocking": "blocked", "blocked_by": "not_found"},
	}
	for setting, row := range fr {
		for _, kind := range viewerKinds {
			w, e, v := setup(kind)
			p := DefaultPrivacy()
			p.WhoCanFriendRequest = setting
			w.privacy[owner] = p
			d, _ := e.CanFriendRequest(ctx, v, owner)
			if codeOf(d) != row[kind] {
				t.Fatalf("friend request %s/%s: %s want %s", setting, kind, codeOf(d), row[kind])
			}
		}
	}
}

func TestMatrixDM(t *testing.T) {
	type out struct {
		mode DMMode
		code string
	}
	// who_can_dm × sender kind (recipient = owner), no existing conversation.
	want := map[string]map[string]out{
		"everyone":  {"friend": {DMDirect, ""}, "follower": {DMDirect, ""}, "other": {DMDirect, ""}},
		"followers": {"friend": {DMDirect, ""}, "follower": {DMDirect, ""}, "other": {DMRequest, ""}},
		"friends":   {"friend": {DMDirect, ""}, "follower": {DMRequest, ""}, "other": {DMRequest, ""}},
		"nobody":    {"friend": {DMDeny, "privacy_restricted"}, "follower": {DMDeny, "privacy_restricted"}, "other": {DMDeny, "privacy_restricted"}},
	}
	for setting, row := range want {
		for kind, o := range row {
			for _, existing := range []bool{false, true} {
				w, e, v := setup(kind)
				p := DefaultPrivacy()
				p.WhoCanDM = setting
				w.privacy[owner] = p
				mode, err := e.CanDM(ctx, v.UserID, owner, existing)
				exp := o
				if existing {
					exp = out{DMDirect, ""} // an active conversation always allows direct messages
				}
				code := ""
				if ae := httpx.AsError(err); ae != nil {
					code = ae.Code
				}
				if mode != exp.mode || code != exp.code {
					t.Fatalf("dm %s/%s existing=%v: (%s,%s) want (%s,%s)", setting, kind, existing, mode, code, exp.mode, exp.code)
				}
			}
		}
	}
	for kind, code := range map[string]string{"blocking": "blocked", "blocked_by": "not_found", "owner": "conflict"} {
		_, e, v := setup(kind)
		mode, err := e.CanDM(ctx, v.UserID, owner, true)
		if mode != DMDeny || !httpx.IsCode(err, code) {
			t.Fatalf("dm %s: %s %v", kind, mode, err)
		}
	}
	w, e, v := setup("friend")
	w.status[owner] = "pending_deletion"
	if mode, err := e.CanDM(ctx, v.UserID, owner, true); mode != DMDeny || !httpx.IsCode(err, "not_found") {
		t.Fatalf("dm to pending deletion: %s %v", mode, err)
	}
	if mode, err := e.CanDM(ctx, "", owner, false); mode != DMDeny || !httpx.IsCode(err, "unauthenticated") {
		t.Fatalf("anonymous dm: %s %v", mode, err)
	}
}

func TestMatrixGuestbookSign(t *testing.T) {
	// guestbooks.who_can_sign × privacy.who_can_sign_guestbook: the stricter wins.
	gbSettings := []string{"everyone", "followers", "friends"}
	ownerSettings := []string{"everyone", "followers", "friends", "nobody"}
	admits := func(s, kind string) bool {
		switch s {
		case "everyone":
			return true
		case "followers":
			return kind == "friend" || kind == "follower"
		case "friends":
			return kind == "friend"
		}
		return false
	}
	for _, gs := range gbSettings {
		for _, os := range ownerSettings {
			for _, kind := range viewerKinds {
				w, e, v := setup(kind)
				p := DefaultPrivacy()
				p.WhoCanSignGuestbook = os
				w.privacy[owner] = p
				g := GuestbookRef{ID: "gbk_G", OwnerID: owner, Moderation: "open", WhoCanSign: gs, AllowPrivate: true}
				d, _ := e.CanSignGuestbook(ctx, v, g, false)
				var want string
				switch {
				case kind == "blocking" || kind == "blocked_by":
					want = "not_found"
				case kind == "anonymous":
					want = "unauthenticated"
				case kind == "owner":
					want = "ok"
				case admits(gs, kind) && admits(os, kind):
					want = "ok"
				default:
					want = "privacy_restricted"
				}
				if codeOf(d) != want {
					t.Fatalf("sign gb=%s owner=%s %s: %s want %s", gs, os, kind, codeOf(d), want)
				}
			}
		}
	}
	t.Run("closed_and_private", func(t *testing.T) {
		_, e, v := setup("friend")
		g := GuestbookRef{ID: "gbk_G", OwnerID: owner, Moderation: "closed", WhoCanSign: "everyone", AllowPrivate: true}
		if d, _ := e.CanSignGuestbook(ctx, v, g, false); codeOf(d) != "not_supported" {
			t.Fatalf("closed: %s", codeOf(d))
		}
		g.Moderation = "approval"
		g.AllowPrivate = false
		if d, _ := e.CanSignGuestbook(ctx, v, g, true); codeOf(d) != "not_supported" {
			t.Fatalf("private disallowed: %s", codeOf(d))
		}
		if d, _ := e.CanSignGuestbook(ctx, v, g, false); !d.Allowed {
			t.Fatalf("approval public: %s", codeOf(d))
		}
	})
	t.Run("site_guestbook_requires_view_access", func(t *testing.T) {
		_, e, v := setup("follower")
		s := site("friends")
		g := GuestbookRef{ID: "gbk_G", OwnerID: owner, Site: &s, Moderation: "open", WhoCanSign: "everyone", AllowPrivate: true}
		if d, _ := e.CanSignGuestbook(ctx, v, g, false); codeOf(d) != "not_found" {
			t.Fatalf("got %s", codeOf(d))
		}
	})
	t.Run("owner_inactive", func(t *testing.T) {
		w, e, v := setup("friend")
		w.status[owner] = "suspended"
		g := GuestbookRef{ID: "gbk_G", OwnerID: owner, Moderation: "open", WhoCanSign: "everyone"}
		if d, _ := e.CanSignGuestbook(ctx, v, g, false); codeOf(d) != "not_found" {
			t.Fatalf("got %s", codeOf(d))
		}
	})
}

func TestMatrixGuestbookEntry(t *testing.T) {
	author := "usr_AUTHOR0000000000000000000"
	g := GuestbookRef{ID: "gbk_G", OwnerID: owner, Moderation: "approval", WhoCanSign: "everyone", AllowPrivate: true}
	for _, vis := range []string{"public", "private"} {
		for _, status := range []string{"pending", "approved", "rejected"} {
			for _, who := range []string{"owner", "author", "other", "anonymous", "blocked_author", "blocked_owner"} {
				w := newWorld()
				e := New(w, w, w, w, nil)
				v := types.Viewer{UserID: viewerID}
				switch who {
				case "owner":
					v.UserID = owner
				case "author":
					v.UserID = author
				case "anonymous":
					v = types.Viewer{}
				case "blocked_author":
					w.rel[[2]string{viewerID, author}] = Relation{BlockedBy: true}
				case "blocked_owner":
					w.rel[[2]string{viewerID, owner}] = Relation{Blocking: true}
				}
				got, _ := e.CanViewGuestbookEntry(ctx, v, g, author, vis, status)
				want := who == "owner" || who == "author" ||
					((who == "other" || who == "anonymous") && vis == "public" && status == "approved")
				if got != want {
					t.Fatalf("entry vis=%s status=%s viewer=%s: %v want %v", vis, status, who, got, want)
				}
			}
		}
	}
	// ADR-0602 refinement (A10): when the owner and the author block each other (either direction), third parties
	// and anonymous viewers no longer see the entry.
	for _, dir := range []Relation{{Blocking: true}, {BlockedBy: true}} {
		for _, viewer := range []types.Viewer{{UserID: viewerID}, {}} {
			w := newWorld()
			e := New(w, w, w, w, nil)
			w.rel[[2]string{owner, author}] = dir
			if ok, _ := e.CanViewGuestbookEntry(ctx, viewer, g, author, "public", "approved"); ok {
				t.Fatalf("entry of an author blocked with the owner (%+v) visible to %q", dir, viewer.UserID)
			}
		}
	}
	w := newWorld()
	e := New(w, w, w, w, nil)
	w.status[author] = "pending_deletion"
	if ok, _ := e.CanViewGuestbookEntry(ctx, types.Viewer{UserID: viewerID}, g, author, "public", "approved"); ok {
		t.Fatal("entry of a pending-deletion author is visible")
	}
}

func TestMatrixProfile(t *testing.T) {
	want := map[string]map[string]ProfileAccess{
		"public":    {"owner": ProfileFull, "friend": ProfileFull, "follower": ProfileFull, "other": ProfileFull, "anonymous": ProfileFull},
		"followers": {"owner": ProfileFull, "friend": ProfileFull, "follower": ProfileFull, "other": ProfileSummary, "anonymous": ProfileSummary},
		"friends":   {"owner": ProfileFull, "friend": ProfileFull, "follower": ProfileSummary, "other": ProfileSummary, "anonymous": ProfileSummary},
		"private":   {"owner": ProfileFull, "friend": ProfileSummary, "follower": ProfileSummary, "other": ProfileSummary, "anonymous": ProfileSummary},
	}
	for setting, row := range want {
		for _, kind := range viewerKinds {
			w, e, v := setup(kind)
			p := DefaultPrivacy()
			p.ProfileVisibility = setting
			p.FollowersListVisibility = setting
			w.privacy[owner] = p
			got, _ := e.CanViewProfile(ctx, v, owner)
			exp, ok := row[kind]
			if !ok {
				exp = ProfileNone // blocked by the owner
				if kind == "blocking" {
					exp = ProfileSummary // the blocker sees the summary (to unblock), never the details
				}
			}
			if got != exp {
				t.Fatalf("profile %s/%s: %d want %d", setting, kind, got, exp)
			}
			d, _ := e.CanViewFollowLists(ctx, v, owner)
			wantList := "privacy_restricted"
			switch {
			case !ok:
				wantList = "not_found"
			case exp == ProfileFull:
				wantList = "ok"
			}
			if codeOf(d) != wantList {
				t.Fatalf("follow lists %s/%s: %s want %s", setting, kind, codeOf(d), wantList)
			}
		}
	}
	for _, st := range []string{"suspended", "deactivated", "pending_deletion"} {
		w, e, v := setup("friend")
		w.status[owner] = st
		if got, _ := e.CanViewProfile(ctx, v, owner); got != ProfileNone {
			t.Fatalf("profile of %s owner: %d", st, got)
		}
		_, e2, v2 := setup("owner")
		e2.SetUserStateSource(w)
		if got, _ := e2.CanViewProfile(ctx, v2, owner); got != ProfileFull {
			t.Fatalf("own profile while %s: %d", st, got)
		}
	}
}

func TestMatrixStoryViewers(t *testing.T) {
	for _, kind := range viewerKinds {
		_, e, v := setup(kind)
		d, _ := e.CanViewStoryViewers(ctx, v, owner)
		want := "not_found"
		switch kind {
		case "owner":
			want = "ok"
		case "anonymous":
			want = "unauthenticated"
		}
		if codeOf(d) != want {
			t.Fatalf("%s: %s want %s", kind, codeOf(d), want)
		}
	}
}

// §5.6 assets.
func TestMatrixAssets(t *testing.T) {
	for _, scope := range []string{"public", "site", "message", "private"} {
		for _, kind := range viewerKinds {
			for _, inManifest := range []bool{false, true} {
				w, e, v := setup(kind)
				s := site("followers")
				a := AssetRef{ID: "ast_A", OwnerID: owner, Scope: scope, Site: &s, InPublishedManifest: inManifest}
				if kind == "friend" {
					w.msgVis[[2]string{"ast_A", viewerID}] = true
				}
				d, _ := e.CanViewAsset(ctx, v, a)
				var want string
				switch {
				case scope == "public":
					want = "ok"
				case kind == "owner":
					want = "ok"
				case scope == "site":
					want = "not_found"
					if inManifest && (kind == "friend" || kind == "follower") {
						want = "ok"
					}
				case scope == "message":
					want = "not_found"
					if kind == "friend" {
						want = "ok" // active member of a conversation with the message
					}
				default:
					want = "not_found"
				}
				if codeOf(d) != want {
					t.Fatalf("asset %s/%s manifest=%v: %s want %s", scope, kind, inManifest, codeOf(d), want)
				}
			}
		}
	}
}

func TestMatrixTransactAndAdmin(t *testing.T) {
	want := map[string]string{"owner": "ok", "friend": "ok", "follower": "ok", "other": "ok",
		"anonymous": "unauthenticated", "blocking": "blocked", "blocked_by": "not_found"}
	for _, kind := range viewerKinds {
		_, e, v := setup(kind)
		d, _ := e.CanTransact(ctx, v, owner)
		if codeOf(d) != want[kind] {
			t.Fatalf("transact %s: %s want %s", kind, codeOf(d), want[kind])
		}
	}
	e := New(nil, nil, nil, nil, nil)
	for _, c := range []struct {
		roles []string
		role  string
		want  string
	}{
		{nil, "moderator", "forbidden"}, {[]string{"moderator"}, "moderator", "ok"}, {[]string{"moderator"}, "admin", "forbidden"},
		{[]string{"admin"}, "admin", "ok"}, {[]string{"admin"}, "moderator", "ok"},
	} {
		d, _ := e.CanAdmin(ctx, types.Viewer{UserID: "usr_X", Roles: c.roles}, c.role)
		if codeOf(d) != c.want {
			t.Fatalf("admin %v/%s: %s want %s", c.roles, c.role, codeOf(d), c.want)
		}
	}
	if d, _ := e.CanAdmin(ctx, types.Viewer{}, "admin"); codeOf(d) != "unauthenticated" {
		t.Fatal("anonymous admin")
	}
}

func TestVisibleUserIDs(t *testing.T) {
	w := newWorld()
	e := New(w, w, w, w, nil)
	ids := []string{"usr_A", "usr_B", "usr_C", "usr_D", "usr_E", viewerID}
	w.rel[[2]string{viewerID, "usr_A"}] = Relation{Blocking: true}
	w.rel[[2]string{viewerID, "usr_B"}] = Relation{BlockedBy: true}
	w.rel[[2]string{viewerID, "usr_C"}] = Relation{MuteSites: true}
	w.status["usr_D"] = "suspended"
	v := types.Viewer{UserID: viewerID}
	for surface, want := range map[Surface]map[string]bool{
		SurfaceHome:    {"usr_A": false, "usr_B": false, "usr_C": false, "usr_D": false, "usr_E": true, viewerID: true},
		SurfaceExplore: {"usr_A": false, "usr_B": false, "usr_C": true, "usr_D": false, "usr_E": true, viewerID: true},
	} {
		got, _ := e.VisibleUserIDs(ctx, v, ids, surface)
		for id, ok := range want {
			if got[id] != ok {
				t.Fatalf("%s %s: %v want %v", surface, id, got[id], ok)
			}
		}
	}
}

func TestRequestCache(t *testing.T) {
	w, e, v := setup("friend")
	c := WithRequestCache(ctx)
	for i := 0; i < 5; i++ {
		if _, err := e.CanViewSite(c, v, site("friends")); err != nil {
			t.Fatal(err)
		}
	}
	if w.calls != 1 {
		t.Fatalf("relation looked up %d times with a request cache", w.calls)
	}
}

func TestKind(t *testing.T) {
	cases := []struct {
		r    Relation
		anon bool
		want Kind
	}{
		{Relation{Blocking: true, Self: true}, false, KindBlocked},
		{Relation{Self: true}, false, KindOwner},
		{Relation{Friend: true, Following: true}, false, KindFriend},
		{Relation{Following: true}, false, KindFollower},
		{Relation{FollowedBy: true}, false, KindOther},
		{Relation{}, true, KindAnonymous},
	}
	for _, c := range cases {
		if got := c.r.Kind(c.anon); got != c.want {
			t.Fatalf("%+v: %s want %s", c.r, got, c.want)
		}
	}
}
