package policy

import (
	"testing"
	"time"
)

// P-3.1 flags as a content gate of every Can* (A10/S1, ADR-0821): the story's own flags gate its site, and
// collections, assets and contents without a Can* of their own (CanViewContent / HiddenContent) are not found for
// everyone but their owner while `removed` or `hidden`; `limited_reach` does not hide them.
func TestModerationFlagGates(t *testing.T) {
	for _, flag := range []FlagSet{{Removed: true}, {Hidden: true}, {LimitedReach: true}} {
		hides := flag.Removed || flag.Hidden
		for _, kind := range viewerKinds {
			w, e, v := setup(kind)
			s := site("public")
			s.Kind, s.StoryID = "story", "sto_X"
			w.flags[[2]string{"story", "sto_X"}] = flag
			w.flags[[2]string{"collection", "col_X"}] = flag
			w.flags[[2]string{"asset", "ast_X"}] = flag
			w.flags[[2]string{"guestbook_entry", "gbe_X"}] = flag
			blocked := kind == "blocking" || kind == "blocked_by"
			wantView := !blocked && (kind == "owner" || !hides)
			d, _ := e.CanViewSite(ctx, v, s)
			if d.Allowed != wantView {
				t.Errorf("story flags %+v, %s: CanViewSite = %s", flag, kind, codeOf(d))
			}
			d, _ = e.CanViewStory(ctx, v, s, time.Time{})
			if d.Allowed != wantView {
				t.Errorf("story flags %+v, %s: CanViewStory = %s", flag, kind, codeOf(d))
			}
			d, _ = e.CanViewCollection(ctx, v, CollectionRef{ID: "col_X", OwnerID: owner, Visibility: "public"})
			if d.Allowed != wantView {
				t.Errorf("collection flags %+v, %s: %s", flag, kind, codeOf(d))
			}
			d, _ = e.CanViewAsset(ctx, v, AssetRef{ID: "ast_X", OwnerID: owner, Scope: "public"})
			if want := kind == "owner" || !hides; d.Allowed != want { // public assets ignore blocks (§5.6)
				t.Errorf("asset flags %+v, %s: %s", flag, kind, codeOf(d))
			}
			d, _ = e.CanViewContent(ctx, v, "guestbook_entry", "gbe_X", owner)
			if want := kind == "owner" || !hides; d.Allowed != want {
				t.Errorf("content flags %+v, %s: %s", flag, kind, codeOf(d))
			}
			hidden, _ := e.HiddenContent(ctx, v, "guestbook_entry", map[string]string{"gbe_X": owner, "gbe_Y": owner})
			if want := kind != "owner" && hides; hidden["gbe_X"] != want || hidden["gbe_Y"] {
				t.Errorf("HiddenContent flags %+v, %s: %v", flag, kind, hidden)
			}
		}
	}
}
