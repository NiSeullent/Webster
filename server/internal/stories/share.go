package stories

import (
	"context"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/share"
)

// share.StorySource (/st/<id> pages, story builds in getSiteBundle, story short links and OG cards) is provided by
// stories; access decisions stay in share (policy.CanViewSite with StoryExpired). policy.StorySource lets the
// engine complete every story-kind SiteRef (ADR-0822).
var (
	_ share.StorySource  = (*Module)(nil)
	_ policy.StorySource = (*Module)(nil)
)

// StoriesBySite implements policy.StorySource: every SiteRef of a story-kind site gets its story's expiry, deletion
// and moderation flags, whichever target type or module built the ref.
func (m *Module) StoriesBySite(ctx context.Context, siteIDs []string) (map[string]policy.StoryState, error) {
	out := map[string]policy.StoryState{}
	if len(siteIDs) == 0 {
		return out, nil
	}
	list, err := m.list(ctx, nil, `SELECT `+storyCols+` FROM stories WHERE site_id = ANY($1)`, siteIDs)
	if err != nil {
		return nil, err
	}
	for _, s := range list {
		sh := toShare(s)
		out[s.SiteID] = policy.StoryState{ID: s.ID, ExpiresAt: sh.ExpiresAt, Deleted: sh.Deleted}
	}
	return out, nil
}

func toShare(s Story) share.Story {
	exp := s.ExpiresAt
	if s.ExpiredAt != nil && s.ExpiredAt.Before(exp) {
		exp = *s.ExpiredAt // expired early (job/moderation): never later than the recorded expiry
	}
	return share.Story{ID: s.ID, SiteID: s.SiteID, OwnerID: s.OwnerID, BuildID: s.BuildID, CreatedAt: s.CreatedAt,
		ExpiresAt: exp, Deleted: s.DeletedAt != nil}
}

// StoryByID implements share.StorySource.
func (m *Module) StoryByID(ctx context.Context, storyID types.StoryID) (share.Story, bool, error) {
	if !ids.Valid(storyID, "sto_") {
		return share.Story{}, false, nil
	}
	s, err := m.Get(ctx, storyID)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return share.Story{}, false, nil
		}
		return share.Story{}, false, err
	}
	return toShare(s), true, nil
}

// StoryBySite implements share.StorySource.
func (m *Module) StoryBySite(ctx context.Context, siteID types.SiteID) (share.Story, bool, error) {
	s, ok, err := m.BySite(ctx, siteID)
	if err != nil || !ok {
		return share.Story{}, false, err
	}
	return toShare(s), true, nil
}
