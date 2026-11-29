package share

import (
	"context"

	"webster/server/internal/dm"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// dm.ShareTargets (site_share messages, shareViaDm, "published" notification titles) is provided by share: it is the
// module that already resolves every share target with its canonical URL and access check (resolveTarget). It replaces
// the transitional read-only bootstrap default (ADR-0502, ADR-0600).
var _ dm.ShareTargets = (*Module)(nil)

// TargetSummarizer is optionally implemented by a TargetResolver registered for a non-site target type (listing,
// collection): the card shown for a shared target. Without it DM cards of that type carry the URL only.
type TargetSummarizer interface {
	// ShareSummary describes the target (no access check; ok=false when it does not exist).
	ShareSummary(ctx context.Context, targetID string) (TargetSummary, bool, error)
}

// TargetSummary is the card of a shared target.
type TargetSummary struct {
	Title        string
	Description  string
	ImageAssetID string
	OwnerID      types.UserID
}

// ResolveShare implements dm.ShareTargets for site, page, story, profile and registered target types.
func (m *Module) ResolveShare(ctx context.Context, v types.Viewer, targetType, targetID string) (dm.ShareTarget, bool, error) {
	var t dm.ShareTarget
	switch targetType {
	case "site", "page", "story", "profile":
	default:
		if m.target(targetType) == nil {
			return t, false, nil
		}
	}
	ti, err := m.resolveTarget(ctx, v, targetType, targetID)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return t, false, nil
		}
		return t, false, err
	}
	t.URL, t.Available = ti.Canonical, ti.Visible
	switch targetType {
	case "site", "page", "story":
		if ti.SiteID == "" {
			return t, false, nil // unknown page or story
		}
		s, err := m.sites.Get(ctx, ti.SiteID)
		if err != nil {
			if httpx.IsCode(err, "not_found") {
				return t, false, nil
			}
			return t, false, err
		}
		t.Title, t.Description, t.OwnerID = s.Title, s.Description, s.OwnerID
		if s.CoverAssetID != nil {
			t.ImageAssetID = *s.CoverAssetID
		}
		if targetType == "page" {
			if p, err := m.sites.PageByID(ctx, targetID); err == nil && p.Title != "" {
				t.Title = p.Title + " · " + s.Title
			}
		}
	case "profile":
		u, err := m.users.Get(ctx, targetID)
		if err != nil {
			if httpx.IsCode(err, "not_found") {
				return t, false, nil
			}
			return t, false, err
		}
		t.Title, t.Description, t.OwnerID = u.DisplayName, u.Bio, u.ID
		if u.AvatarAssetID != nil {
			t.ImageAssetID = *u.AvatarAssetID
		}
		if t.Available {
			acc, err := m.d.Policy.CanViewProfile(ctx, v, u.ID)
			if err != nil {
				return t, false, err
			}
			if acc == policy.ProfileSummary {
				t.Description = ""
			}
		}
	default:
		if sum, ok := m.target(targetType).(TargetSummarizer); ok {
			s, exists, err := sum.ShareSummary(ctx, targetID)
			if err != nil {
				return t, false, err
			}
			if !exists {
				return t, false, nil
			}
			t.Title, t.Description, t.ImageAssetID, t.OwnerID = s.Title, s.Description, s.ImageAssetID, s.OwnerID
		}
	}
	return t, true, nil
}
