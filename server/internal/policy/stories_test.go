package policy

import (
	"context"
	"testing"
	"time"
)

type fakeStories map[string]StoryState

func (f fakeStories) StoriesBySite(_ context.Context, ids []string) (map[string]StoryState, error) {
	out := map[string]StoryState{}
	for _, id := range ids {
		if s, ok := f[id]; ok {
			out[id] = s
		}
	}
	return out, nil
}

// A story-kind SiteRef built without its story (site/page/comment targets, forms, feed signals, notifications) is
// completed by the engine (ADR-0822): the story's expiry, deletion and flags — limited_reach included — apply.
func TestStoryResolution(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	storySite := func() SiteRef { s := site("public"); s.Kind = "story"; return s }
	cases := []struct {
		name     string
		story    StoryState
		flags    FlagSet
		wantView map[string]bool // non-owner viewer kinds → allowed
		listed   bool            // Explore listing for anonymous
	}{
		{"active", StoryState{ID: "sto_A", ExpiresAt: now.Add(time.Hour)}, FlagSet{}, nil, true},
		{"expired", StoryState{ID: "sto_A", ExpiresAt: now.Add(-time.Hour)}, FlagSet{}, map[string]bool{}, false},
		{"deleted", StoryState{ID: "sto_A", ExpiresAt: now.Add(time.Hour), Deleted: true}, FlagSet{}, map[string]bool{}, false},
		{"removed", StoryState{ID: "sto_A", ExpiresAt: now.Add(time.Hour)}, FlagSet{Removed: true}, map[string]bool{}, false},
		{"limited", StoryState{ID: "sto_A", ExpiresAt: now.Add(time.Hour)}, FlagSet{LimitedReach: true}, nil, false},
	}
	for _, c := range cases {
		for _, kind := range []string{"anonymous", "other", "friend"} {
			w, e, v := setup(kind)
			e.SetStorySource(fakeStories{storySite().ID: c.story})
			w.flags[[2]string{"story", "sto_A"}] = c.flags
			want := true
			if c.wantView != nil {
				want = c.wantView[kind]
			}
			d, _ := e.CanViewSite(ctx, v, storySite())
			if d.Allowed != want {
				t.Errorf("%s story, %s: CanViewSite = %s, want allowed=%v", c.name, kind, codeOf(d), want)
			}
			dc, _ := e.CanComment(ctx, v, TargetRef{Site: storySite(), Type: "site", ID: storySite().ID})
			if want && kind != "anonymous" && !dc.Allowed || !want && dc.Allowed {
				t.Errorf("%s story, %s: CanComment via the site target = %s", c.name, kind, codeOf(dc))
			}
			if kind == "anonymous" {
				ok, _ := e.CanListSite(ctx, v, storySite(), SurfaceExplore)
				got, _ := e.FilterListable(ctx, v, []SiteRef{storySite()}, SurfaceExplore)
				if ok != c.listed || (len(got) == 1) != c.listed {
					t.Errorf("%s story: Explore listing CanListSite=%v FilterListable=%d, want %v", c.name, ok, len(got), c.listed)
				}
			}
		}
		// The owner keeps expired and removed stories (archive, P-3.1 notice); deleted ones are gone (D-7.1).
		_, e, v := setup("owner")
		e.SetStorySource(fakeStories{storySite().ID: c.story})
		d, _ := e.CanViewSite(ctx, v, storySite())
		if d.Allowed == c.story.Deleted {
			t.Errorf("%s story, owner: CanViewSite = %s", c.name, codeOf(d))
		}
	}
	// A story-kind site that was never posted as a story keeps the plain site rules.
	_, e, v := setup("anonymous")
	e.SetStorySource(fakeStories{})
	if d, _ := e.CanViewSite(ctx, v, storySite()); !d.Allowed {
		t.Errorf("story-kind site without a story: %s", codeOf(d))
	}
}

// UnlistedContent: HiddenContent plus limited_reach on Feed/Explore for everyone (D-5.6).
func TestUnlistedContent(t *testing.T) {
	for _, kind := range []string{"owner", "other", "anonymous"} {
		w, e, v := setup(kind)
		w.flags[[2]string{"product", "prd_R"}] = FlagSet{Removed: true}
		w.flags[[2]string{"product", "prd_L"}] = FlagSet{LimitedReach: true}
		owners := map[string]string{"prd_R": owner, "prd_L": owner, "prd_OK": owner}
		ex, _ := e.UnlistedContent(ctx, v, "product", owners, SurfaceExplore)
		if ex["prd_R"] != (kind != "owner") || !ex["prd_L"] || ex["prd_OK"] {
			t.Errorf("%s Explore: %v", kind, ex)
		}
		pr, _ := e.UnlistedContent(ctx, v, "product", owners, SurfaceProfile)
		if pr["prd_R"] != (kind != "owner") || pr["prd_L"] || pr["prd_OK"] {
			t.Errorf("%s profile: %v", kind, pr)
		}
	}
}
