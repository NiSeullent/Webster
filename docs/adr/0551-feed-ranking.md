# ADR-0551: Feed ranking, home timeline and signal aggregation

- Status: Accepted
- Date: 2026-11-29
- Owner: A05
- Related: server-modules.md §2.10, data-model.md §4.10 and §5.3, viewport.md §13, ADR-0552 (listing catalog)

## 1. Quality score (stored in `site_stats.score`)

Engagement mass of a site from its lifetime counters:

    E = completes + 2·reactions + 3·comments + 3·bookmarks + 4·shares + 2·follows
        + min(total_dwell_ms / 30 000, 4·visits) − 0.5·skips

Bayesian average per exposure, prior μ = 0.2 with weight α = 10:

    N = max(impressions, visits)
    score = max(0, (E + α·μ) / (N + α))

A site without data scores 0.2. `site_stats.trending_score = max(0, E_day(today) + 0.5·E_day(yesterday))` with
`E_day = completes + 2·reactions + 3·comments + 4·shares + 2·follows + 0.2·visits − 0.5·skips` (from
`site_stats_daily`). Both are recomputed after every aggregation and by the `feed.trending` job (10 min).

## 2. Aggregation (`feed-aggregator`, `feed-aggregator-events`)

- `postFeedSignals` validates each signal (site visible to the viewer, build of that site, WIR page key mapped to the
  `pag_` id, mode, numeric ranges, timestamp within −7 d…+5 min; `build_id: "preview"` is rejected), inserts it with
  `ON CONFLICT DO NOTHING` on `(visit_id, kind, page_id, occurred_at)` (duplicates are counted, not stored) and emits
  `webster.feed.signals` with the inserted `seqs` (additive to the realtime.md payload). Anonymous viewers need the
  `X-Webster-Client` header; `anon_id = hex(HMAC(secret, "anon:" + UTC date + ":" + client id))[:32]` (daily salted
  hash, never an IP). The contract's `oneOf [BuildId, const: preview]` is ambiguous for the 3.0 request validator, so
  the handler validates the batch itself (`SkipBodyValidation`).
- The aggregator folds the rows under `bus.Once`: visits (first row of a visit), unique viewers (first `page_view` of a
  viewer for the site), page views, dwell, completes, skips, impressions (`webster.feed.impressions` from `getFeed`),
  and engagement events (`engage.reacted/commented/comment_deleted/bookmarked`, `social.followed` with `via_site_id`,
  `share.link_created`) into `site_stats` and `site_stats_daily`.
- Learning (only with `privacy_settings.personalized_feed`): `user_interests` (tags of the site) and `user_affinities`
  (creator) decay with a 14-day half-life, `w ← w·exp(−ln2·Δt/14 d) + Δ`, with Δ = +1 complete, +0.2 dwell ≥ 10 s,
  −0.3 skip (floored at 0), +0.5 reaction, +0.8 comment, +1 bookmark.

## 3. Ranking (`getFeed`)

Candidates (public, non-story catalog rows; ADR-0552): the 200 freshest, the 200 best by `score`, up to 100 from
followed users and friends, and 200 sharing a tag with the viewer's top-20 interests. Excluded: own sites,
`feed_feedback` (site, creator, tag), and everything `policy.FilterListable(SurfaceFeed)` rejects (unlisted,
followers/friends/private, removed, deleted, unpublished, flags, blocked either way, muted, inactive owners).

    q = score / (score + 1)                 F = 2^(−age / 48 h)
    I = 1 − e^(−Σ interest weights of the site's tags)
    A = 1 − e^(−affinity weight of the creator)
    G = 1 (friend), 0.8 (followed), 0
    J = (FNV-1a-64(seed ‖ 0x00 ‖ site_id) >> 11) / 2^53   (deterministic jitter in [0, 1))
    S = 1.0·q + 0.6·F + 0.8·I + 0.5·A + 0.4·G + 0.05·J

Order: unseen before seen (sites viewed in the last 3 days, Valkey sorted set per viewer, fed by `page_view`,
`site_complete` and `site_skip` signals; seen sites are back-filled, never dropped, so small catalogs do not run dry),
then S descending, then site id. Diversity is applied separately to the unseen and the seen group: at each position
take the best remaining item that keeps every window of 10 consecutive items within ≤ 2 sites per creator, ≤ 6 per
kind and ≤ 5 per primary tag; if none fits, the item with the lightest violation (creator 4, kind 2, tag 1). Reason:
`friend`, `following`, `interest` (I ≥ 0.3), `trending` (trending_score ≥ 1), `fresh` (≤ 72 h), `similar` (I > 0),
else `trending`.

The ranked list (≤ 500) is a snapshot cached in Valkey for 30 min per (viewer, seed); `next_cursor` carries the seed
and the offset. Every page is re-read and re-checked through `FilterListable` before rendering, so a site that
became non-listable after the snapshot never leaves the server. `start_site_id` is put first on the first page when
the viewer may view it (`CanViewSite`, e.g. an unlisted site opened by link). Block, mute and feedback invalidate the
viewer's snapshots. Everything is a pure function of (candidates, clock, seed), so tests are deterministic
(`rank_test.go`).

## 4. Home (`getHome`)

The first page starts with a `story_ring` item (ADR-0553). Then publications of the viewer, followed users and
friends from the catalog (`kind <> story`), merged by time with sites friends recently reacted to (`reason:
suggested`, from `engage` through the consumer-declared `feed.ActivitySource`). Keyset cursor `(at, site_id)`.
Every site passes `FilterListable(SurfaceHome)` (followers/friends visibility for eligible viewers, mutes, blocks).
Reasons: `own`, `friend`, `following`, `suggested`.

## Consequences

Ranking is explainable and reproducible; quality needs exposures to move away from the prior. Counts on cards
(`SiteCard.counts`) come from `site_stats` and lag the engagement events by the consumer delay.
