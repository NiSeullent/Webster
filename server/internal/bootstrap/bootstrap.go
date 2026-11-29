// Package bootstrap provides transitional default implementations of cross-module contracts whose owning modules
// are built in later stages (ADR-0502). Each default is installed with kernel.ProvideDefault (or a named hook), so the
// owning module replaces it simply by providing the same interface (or registering a hook with the same name):
//
//	contract                         default here                       replaced by
//	users.GuestbookLookup            read/create user guestbook row     guestbook (A06)
//	users.FriendRequestLookup        policy/pgsource (read-only)        social (A05)
//	users.ProfileSiteValidator       read-only check on sites           sites (A07)
//	media.SiteResolver               read-only sites row, no manifest   sites (A07)
//	moderation.Blocker               block + relation cleanup (D-4.2)   social (A05)
//	moderation "site" resolver       read-only sites row                sites/share (A07/A08)
//	policy.RelationSource            policy/pgsource                    social (A05)
//	provisioner notify.settings      INSERT notification_settings       notify (A06)
//	provisioner guestbook.user       INSERT guestbooks (user)           guestbook (A06)
//	eraser engage.comments           tombstone authored comments        engage (A05)
//	eraser business.commerce         anonymise orders                   business (A09)
//	eraser dm.conversations          close direct/last-member groups    dm (A06)
//
// Every SQL statement here touches a table owned by another module; that is the only reason this package exists,
// and its contents should shrink to nothing as Stage B lands.
package bootstrap

import (
	"context"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/policy/pgsource"
	"webster/server/internal/users"
)

// Register installs the named hooks. It runs before the module factories, so a module registering a hook with the
// same name replaces the default while keeping its position in the order.
func Register(d *kernel.Deps) {
	d.Hooks.SetUserProvisioner("notify.settings", func(ctx context.Context, tx db.Querier, userID string) error {
		_, err := tx.Exec(ctx, `INSERT INTO notification_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, userID)
		return err
	})
	d.Hooks.SetUserProvisioner("guestbook.user", func(ctx context.Context, tx db.Querier, userID string) error {
		_, err := tx.Exec(ctx, `INSERT INTO guestbooks (id, owner_type, user_id, owner_id) VALUES ($1, 'user', $2, $2)
			ON CONFLICT (user_id) DO NOTHING`, ids.New(ids.Guestbook), userID)
		return err
	})
	d.Hooks.AddEraser(pdata.EraserFunc{N: "engage.comments", F: func(ctx context.Context, userID string) error {
		// data-model.md §8 step 2: required by the CHECK on comments.author_id before DELETE FROM users.
		_, err := d.DB.Pool.Exec(ctx, `UPDATE comments SET body = '', mentions = '{}', deleted_at = now()
			WHERE author_id = $1 AND deleted_at IS NULL`, userID)
		return err
	}})
	d.Hooks.AddEraser(pdata.EraserFunc{N: "business.commerce", F: func(ctx context.Context, userID string) error {
		// data-model.md §8 step 3.
		if _, err := d.DB.Pool.Exec(ctx, `UPDATE orders SET buyer_snapshot = '{"name":"(탈퇴한 사용자)"}'::jsonb, buyer_note = NULL,
			shipping = shipping - 'name' - 'phone' - 'email' - 'address' - 'address1' - 'address2' - 'postal_code'
			WHERE buyer_id = $1`, userID); err != nil {
			return err
		}
		_, err := d.DB.Pool.Exec(ctx, `UPDATE orders o SET seller_snapshot = jsonb_build_object('name', o.seller_snapshot->'name')
			FROM businesses b WHERE o.business_id = b.id AND b.owner_id = $1`, userID)
		return err
	}})
	d.Hooks.AddEraser(pdata.EraserFunc{N: "dm.conversations", F: func(ctx context.Context, userID string) error {
		// data-model.md §8 step 5.
		_, err := d.DB.Pool.Exec(ctx, `DELETE FROM conversations c WHERE c.id IN (
			SELECT cm.conversation_id FROM conversation_members cm JOIN conversations cc ON cc.id = cm.conversation_id
			WHERE cm.user_id = $1 AND (cc.kind = 'direct' OR NOT EXISTS (
				SELECT 1 FROM conversation_members o WHERE o.conversation_id = cm.conversation_id
				AND o.user_id <> $1 AND o.state = 'active')))`, userID)
		return err
	}})
}

// ProvideDefaults installs default implementations for contracts no module provided. It runs after the module
// factories and before Wire.
func ProvideDefaults(d *kernel.Deps) {
	rel := pgsource.New(d.DB.Pool)
	kernel.ProvideDefault[policy.RelationSource](d.Registry, rel)
	kernel.ProvideDefault[users.FriendRequestLookup](d.Registry, rel)
	kernel.ProvideDefault[users.GuestbookLookup](d.Registry, guestbooks{d})
	kernel.ProvideDefault[users.ProfileSiteValidator](d.Registry, sites{d})
	kernel.ProvideDefault[media.SiteResolver](d.Registry, sites{d})
	kernel.ProvideDefault[moderation.Blocker](d.Registry, blocker{d})
	provideA06Defaults(d) // a06.go
}

// Wire registers default moderation target resolvers for types without an owner yet. It runs after modules' Wire,
// and only fills gaps.
func Wire(d *kernel.Deps) {
	reg, ok := kernel.Lookup[moderation.TargetRegistry](d.Registry)
	if !ok {
		return
	}
	if h, ok := reg.(interface{ HasTargetResolver(string) bool }); ok && h.HasTargetResolver("site") {
		return
	}
	reg.AddTargetResolver("site", sites{d})
}

// ---------------------------------------------------------------------------------------------------------------

type guestbooks struct{ d *kernel.Deps }

func (g guestbooks) UserGuestbook(ctx context.Context, userID string) (policy.GuestbookRef, bool, error) {
	ref := policy.GuestbookRef{OwnerID: userID}
	q := `SELECT id, moderation, who_can_sign, allow_private FROM guestbooks WHERE user_id = $1`
	err := g.d.DB.Pool.QueryRow(ctx, q, userID).Scan(&ref.ID, &ref.Moderation, &ref.WhoCanSign, &ref.AllowPrivate)
	if db.IsNoRows(err) {
		// Lazily provision (DDL 0008: guestbooks are created on first access).
		if _, err := g.d.DB.Pool.Exec(ctx, `INSERT INTO guestbooks (id, owner_type, user_id, owner_id)
			SELECT $1, 'user', u.id, u.id FROM users u WHERE u.id = $2 ON CONFLICT (user_id) DO NOTHING`,
			ids.New(ids.Guestbook), userID); err != nil {
			return ref, false, err
		}
		err = g.d.DB.Pool.QueryRow(ctx, q, userID).Scan(&ref.ID, &ref.Moderation, &ref.WhoCanSign, &ref.AllowPrivate)
		if db.IsNoRows(err) {
			return ref, false, nil
		}
	}
	return ref, err == nil, err
}

type sites struct{ d *kernel.Deps }

func (s sites) SiteRef(ctx context.Context, siteID string) (policy.SiteRef, bool, error) {
	var r policy.SiteRef
	var rem, del bool
	err := s.d.DB.Pool.QueryRow(ctx, `SELECT id, owner_id, visibility, state, kind, comments_enabled, reactions_enabled,
		removed_at IS NOT NULL, deleted_at IS NOT NULL FROM sites WHERE id = $1`, siteID).
		Scan(&r.ID, &r.OwnerID, &r.Visibility, &r.State, &r.Kind, &r.CommentsEnabled, &r.ReactionsEnabled, &rem, &del)
	if db.IsNoRows(err) {
		return r, false, nil
	}
	r.Removed, r.Deleted = rem, del
	return r, err == nil, err
}

// InPublishedManifest: the manifest index belongs to compile (A07); until it exists, no asset is considered part of
// a publication, so site assets are owner-only (fail closed).
func (s sites) InPublishedManifest(context.Context, string, string) (bool, error) { return false, nil }

func (s sites) ValidProfileSite(ctx context.Context, userID, siteID string) (bool, error) {
	var ok bool
	err := s.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM sites WHERE id = $1 AND owner_id = $2
		AND kind = 'profile' AND deleted_at IS NULL)`, siteID, userID).Scan(&ok)
	return ok, err
}

func (s sites) ResolveTarget(ctx context.Context, v types.Viewer, _ string, id string) (moderation.TargetInfo, error) {
	ref, ok, err := s.SiteRef(ctx, id)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	if !ok {
		return moderation.TargetInfo{}, httpx.ErrNotFound()
	}
	d, err := s.d.Policy.CanViewSite(ctx, v, ref)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	if !d.Allowed {
		return moderation.TargetInfo{}, httpx.ErrNotFound()
	}
	var title string
	var build *string
	_ = s.d.DB.Pool.QueryRow(ctx, `SELECT title, published_build_id FROM sites WHERE id = $1`, id).Scan(&title, &build)
	return moderation.TargetInfo{OwnerID: ref.OwnerID, Evidence: map[string]any{"title": title, "build_id": build,
		"visibility": ref.Visibility}}, nil
}

type blocker struct{ d *kernel.Deps }

// Block implements the block effects of data-model.md §4.2 in one transaction.
func (b blocker) Block(ctx context.Context, blockerID, blockedID string) error {
	return b.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
			blockerID, blockedID); err != nil {
			return err
		}
		stmts := []string{
			`DELETE FROM follows WHERE (follower_id = $1 AND followee_id = $2) OR (follower_id = $2 AND followee_id = $1)`,
			`DELETE FROM friendships WHERE user_a = least($1, $2) AND user_b = greatest($1, $2)`,
			`UPDATE friend_requests SET status = 'cancelled', responded_at = now() WHERE status = 'pending'
				AND ((from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1))`,
			`UPDATE message_requests SET status = 'declined', responded_at = now() WHERE status = 'pending'
				AND ((from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1))`,
			`UPDATE conversation_members SET archived = true WHERE user_id = $1 AND conversation_id IN
				(SELECT id FROM conversations WHERE direct_key = least($1, $2) || ':' || greatest($1, $2))`,
		}
		for _, s := range stmts {
			if _, err := tx.Exec(ctx, s, blockerID, blockedID); err != nil {
				return err
			}
		}
		_, err := b.d.Bus.Enqueue(ctx, tx, "webster.social.blocked", bus.UserActor(blockerID),
			map[string]any{"blocker_id": blockerID, "blocked_id": blockedID})
		return err
	})
}
