# ADR-0503: Policy refinements found while implementing the matrix

- Status: Accepted (rule owners A05/A06 to review, server-modules.md §2.2)
- Date: 2026-11-29
- Owner: A04
- Related: server-modules.md §3, data-model.md §5, openapi.yaml `Relationship`

## Decisions

1. **Profile of a user the viewer blocks.** D-5.2 makes blocked-in-either-direction content not found, but the contract's
   `Relationship.blocking` ("The viewer blocks this user. (Being blocked BY the user yields 404.)") requires the blocker to
   see the profile to unblock. `CanViewProfile` returns `ProfileNone` (404) when the *owner* blocks the viewer and
   `ProfileSummary` (restricted summary, no details, no counts) when the *viewer* blocks the owner. Everything else the
   blocked user owns stays not found for the blocker.
2. **Extra reasons.** `Decision.Reason` adds `blocked` (403, the viewer blocks the target: follow, friend request,
   transact) and `conflict` (409, self-follow / self-friend-request), matching the action table's denial codes.
   `closed` maps to 422 `not_supported` (closed guestbook, private entries disabled) because the contract has no
   `closed` error code.
3. **`CanDM` errors.** On `DMDeny` the returned error is the API error to send: `blocked` (sender blocks recipient),
   `not_found` (recipient blocks sender or is inactive), `privacy_restricted` (`who_can_dm = nobody` without an active
   conversation), `conflict` (self). Infrastructure failures are plain errors. `existingActive` always yields `direct`.
4. **Owner access.** The owner bypasses audience and gates (removed, unpublished, expired, flags, own inactive status)
   but not soft deletion (D-7.1). `CanEditSite` answers 404 to non-owners so Studio ids do not leak.
5. **Mutes on listings.** Mutes affect feed and home only (D-5.8): `mute_sites` for non-story sites, `mute_stories`
   for story sites. `VisibleUserIDs` drops muted users on home/feed when either flag is set.
6. **Guestbook entries.** The owner sees every entry except those by users blocked in either direction; the author sees
   their own entries in any status; everyone else sees approved public entries of active authors whose relation to
   both owner and author is not blocked.
7. **Request cache.** Relation, status, privacy and flag lookups are memoised per request (`policy.WithRequestCache`,
   installed by `app` for every HTTP request); cross-request caching belongs to the sources (P-3.2).
8. **Message assets.** `CanViewAsset` for `message` scope consults `policy.MessageAssetSource` (dm, A06); without it such
   assets are owner-only.
