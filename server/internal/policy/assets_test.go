package policy

import "testing"

// §5.6 public assets are public only while the owner is active (A9.5): suspended, deactivated and deleting owners'
// public uploads are not found for everyone else; the owner keeps them.
func TestPublicAssetFollowsOwnerStatus(t *testing.T) {
	for _, st := range []string{"suspended", "deactivated", "pending_deletion", ""} {
		for _, kind := range viewerKinds {
			w, e, v := setup(kind)
			w.status[owner] = st
			d, _ := e.CanViewAsset(ctx, v, AssetRef{ID: "ast_P", OwnerID: owner, Scope: "public"})
			want := "not_found"
			if kind == "owner" {
				want = "ok"
			}
			if codeOf(d) != want {
				t.Errorf("public asset, owner %q, viewer %s: %s want %s", st, kind, codeOf(d), want)
			}
		}
	}
}
