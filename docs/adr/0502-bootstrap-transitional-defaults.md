# ADR-0502: Transitional defaults for contracts owned by later stages

- Status: Accepted (shrinks as Stage B lands). Stage C (A10): every default in the table below is now provided by its owning module and was deleted from `internal/bootstrap` (with `policy/pgsource`); the A06 consumer-side defaults `dm.ShareTargets` and `notify.FollowerSource` are now provided by share and social (ADR-0820), and the `internal/bootstrap` package has been deleted. Superseded.
- Date: 2026-11-29
- Owner: A04
- Related: data-model.md §4.1, §4.2, §8; server-modules.md §2; ADR-0500

## Context

Stage-A operations depend on tables of Stage-B modules: registration must create the notification settings and the
user guestbook (`Me.guestbook_id` is required); profiles show the relationship (social tables); the erasure cascade
tombstones comments, anonymises orders and closes conversations before `DELETE FROM users` can succeed; reports may
block the reported user; site assets need the site's visibility.

## Decision

`internal/bootstrap` installs default implementations, each replaceable by the owning module without touching A04 code:

| Contract | Default | Replaced by |
|---|---|---|
| `policy.RelationSource`, `users.FriendRequestLookup` | `policy/pgsource` (read-only SQL) | social (A05): `kernel.Provide[policy.RelationSource]` |
| `users.GuestbookLookup` | read (lazily create) the user guestbook | guestbook (A06) |
| `users.ProfileSiteValidator`, `media.SiteResolver` | read-only `sites` row; never in a published manifest | sites/compile (A07) |
| `moderation.Blocker` | block + data-model §4.2 cleanup + `social.blocked` event | social (A05) |
| moderation target resolver `site` | read-only `sites` + `policy.CanViewSite` | sites/share (A07/A08) via `TargetRegistry.AddTargetResolver` |
| user provisioners `notify.settings`, `guestbook.user` | INSERT … ON CONFLICT DO NOTHING | notify / guestbook (A06): `Hooks.SetUserProvisioner` with the same name |
| erasers `engage.comments`, `business.commerce`, `dm.conversations` | data-model §8 steps 2, 3, 5 | engage (A05), business (A09), dm (A06): `Hooks.AddEraser` with the same name |

Interface defaults use `kernel.ProvideDefault` (installed after all factories, only when nobody provided the type);
named hooks keep their position when replaced. `bootstrap`, `seed` and `testkit` are the only packages exempt from the
table-ownership lint.

## Consequences

- Stage A is fully functional against the real schema; Stage-B agents get a working baseline and replace one piece at
  a time. When a module provides its implementation, the default becomes dead code and may be deleted from
  `bootstrap` during integration.
- Until A07 provides `media.SiteResolver`, site-scope assets are owner-only (fail closed).
