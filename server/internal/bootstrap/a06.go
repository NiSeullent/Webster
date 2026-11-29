package bootstrap

// Transitional defaults for the consumer-side contracts of the A06 modules (ADR-0502, ADR-0600):
//
//	contract                 default here                                   replaced by
//	dm.ShareTargets          read-only sites / site_pages / stories /       sites + share (A07/A08), marketplace (A09)
//	                         marketplace_listings rows + policy
//	notify.FollowerSource    read-only follows ∪ friendships                social (A05)

import (
	"context"
	"net/url"
	"time"

	"webster/server/internal/dm"
	"webster/server/internal/kernel"
	"webster/server/internal/notify"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/users"
)

func provideA06Defaults(d *kernel.Deps) {
	kernel.ProvideDefault[dm.ShareTargets](d.Registry, shareTargets{d})
	kernel.ProvideDefault[notify.FollowerSource](d.Registry, followers{d})
}

type shareTargets struct{ d *kernel.Deps }

func (s shareTargets) base() string { return s.d.Config.PublicURL }

// ResolveShare implements dm.ShareTargets for site, page, story, profile and listing targets.
func (s shareTargets) ResolveShare(ctx context.Context, v types.Viewer, targetType, targetID string) (dm.ShareTarget, bool, error) {
	pool := s.d.DB.Pool
	var t dm.ShareTarget
	siteCols := `s.id, s.owner_id, s.visibility, s.state, s.kind, s.comments_enabled, s.reactions_enabled,
		s.removed_at IS NOT NULL, s.deleted_at IS NOT NULL, s.title, s.description, coalesce(s.cover_asset_id, '')`
	scanSite := func(row interface{ Scan(...any) error }, extra ...any) (policy.SiteRef, error) {
		var r policy.SiteRef
		dest := append([]any{&r.ID, &r.OwnerID, &r.Visibility, &r.State, &r.Kind, &r.CommentsEnabled, &r.ReactionsEnabled,
			&r.Removed, &r.Deleted, &t.Title, &t.Description, &t.ImageAssetID}, extra...)
		return r, row.Scan(dest...)
	}
	switch targetType {
	case "site":
		ref, err := scanSite(pool.QueryRow(ctx, `SELECT `+siteCols+` FROM sites s WHERE s.id = $1`, targetID))
		if db.IsNoRows(err) {
			return t, false, nil
		} else if err != nil {
			return t, false, err
		}
		t.OwnerID, t.URL = ref.OwnerID, s.base()+"/s/"+url.PathEscape(ref.ID)
		dec, err := s.d.Policy.CanViewSite(ctx, v, ref)
		if err != nil {
			return t, false, err
		}
		t.Available = dec.Allowed
		return t, true, nil
	case "page":
		var slug, pageTitle string
		var present bool
		ref, err := scanSite(pool.QueryRow(ctx, `SELECT `+siteCols+`, p.slug, p.title, p.present
			FROM site_pages p JOIN sites s ON s.id = p.site_id WHERE p.id = $1`, targetID), &slug, &pageTitle, &present)
		if db.IsNoRows(err) {
			return t, false, nil
		} else if err != nil {
			return t, false, err
		}
		if pageTitle != "" {
			t.Title = pageTitle + " · " + t.Title
		}
		t.OwnerID, t.URL = ref.OwnerID, s.base()+"/s/"+url.PathEscape(ref.ID)+"/"+url.PathEscape(slug)
		dec, err := s.d.Policy.CanViewSite(ctx, v, ref)
		if err != nil {
			return t, false, err
		}
		t.Available = dec.Allowed && present
		return t, true, nil
	case "story":
		var expires time.Time
		var deleted bool
		ref, err := scanSite(pool.QueryRow(ctx, `SELECT `+siteCols+`, st.expires_at, st.deleted_at IS NOT NULL
			FROM stories st JOIN sites s ON s.id = st.site_id WHERE st.id = $1`, targetID), &expires, &deleted)
		if db.IsNoRows(err) {
			return t, false, nil
		} else if err != nil {
			return t, false, err
		}
		t.OwnerID, t.URL = ref.OwnerID, s.base()+"/st/"+url.PathEscape(targetID)
		ref.StoryExpired = !time.Now().Before(expires)
		dec, err := s.d.Policy.CanViewStory(ctx, v, ref, expires)
		if err != nil {
			return t, false, err
		}
		t.Available = dec.Allowed && !deleted
		return t, true, nil
	case "profile":
		ur, err := kernel.MustLookup[users.Reader](s.d.Registry)
		if err != nil {
			return t, false, err
		}
		u, err := ur.Get(ctx, targetID)
		if err != nil {
			return t, false, nil // unknown user
		}
		t.Title, t.Description, t.OwnerID = u.DisplayName, u.Bio, u.ID
		if u.AvatarAssetID != nil {
			t.ImageAssetID = *u.AvatarAssetID
		}
		t.URL = s.base() + "/@" + url.PathEscape(u.Handle)
		acc, err := s.d.Policy.CanViewProfile(ctx, v, u.ID)
		if err != nil {
			return t, false, err
		}
		t.Available = acc != policy.ProfileNone
		if acc == policy.ProfileSummary {
			t.Description = ""
		}
		return t, true, nil
	case "listing":
		var status string
		err := pool.QueryRow(ctx, `SELECT seller_id, title, summary, coalesce(cover_asset_id, ''), status
			FROM marketplace_listings WHERE id = $1`, targetID).Scan(&t.OwnerID, &t.Title, &t.Description, &t.ImageAssetID, &status)
		if db.IsNoRows(err) {
			return t, false, nil
		} else if err != nil {
			return t, false, err
		}
		t.URL = s.base() + "/marketplace/" + url.PathEscape(targetID)
		rel, err := s.d.Policy.Relation(ctx, v.UserID, t.OwnerID)
		if err != nil {
			return t, false, err
		}
		t.Available = !rel.Blocked() && (rel.Self || status == "published" || status == "unlisted")
		return t, true, nil
	}
	return t, false, nil
}

type followers struct{ d *kernel.Deps }

// FollowerIDs implements notify.FollowerSource (followers ∪ friends, ordered by id).
func (f followers) FollowerIDs(ctx context.Context, userID, after string, limit int) ([]string, error) {
	rows, err := f.d.DB.Pool.Query(ctx, `SELECT id FROM (
			SELECT follower_id AS id FROM follows WHERE followee_id = $1
			UNION SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END FROM friendships WHERE user_a = $1 OR user_b = $1
		) x WHERE id > $2 ORDER BY id LIMIT $3`, userID, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}
