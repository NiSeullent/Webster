# Integration backlog (collected by the integrator from agent reports, Stage A/B)

Items are cross-agent seams that no single feature agent could close on its own branch. Stage C (A10 + integrator)
works through them; each item is marked done in `docs/status/A10.md` when fixed and verified.

**Status (final integration, A10 W1–W5 merged):** every item 1–24 is done. Items 1–19 and 23 were closed in Stage C
step 1, items 20–22 in Stage C step 2 (details and tests in `docs/status/A10.md`). Item 24 was closed by the final
integration: the W2 add/add conflict kept the W1 script, `PENDING` is empty and CI runs `check-op-coverage --strict`.
Item 19's workflow is written, every step runs locally, and on GitHub [run 46343316630](https://github.com/NiSeullent/Webster/actions/runs/46343316630) passed all 14 jobs (see CONFORMANCE.md U6).
Requirement-level status of the whole Master Order, the final regression and everything still unverifiable is in
[`CONFORMANCE.md`](CONFORMANCE.md).

## Dependencies / build
1. Multiple React copies in the lockfile (19.1.10 from `@webster/viewport` dev deps, 19.3.0, 19.3.1) and two
   react-native type versions (0.81.6 in viewport, 0.88.1 elsewhere). Align on one React and one RN version
   (Expo SDK 58's pins) across all packages and apps; verify no duplicate React in web/mobile bundles.
2. Go tests that publish sites need `packages/cli/dist/wv.mjs` rebuilt (templates are compiled into it). Make the
   failure explicit (testkit check: CLI older than its sources ⇒ clear error) and keep CI building the CLI first.
3. `compile/TestSandboxLimits` (cpu sub-case) is flaky under heavy host load — make the classification robust.

## Duplicates / dead code
4. Two `.wdesign` resolvers: `packages/design/src/wdesign/*` (A03 reference) and the compiler's `design.ts` (A01).
   Two copies of `base.wdesign` (`packages/design/base/` and `packages/wview-lang/stdlib/`). Make the compiler the
   single source of truth; design package should re-export/consume it or be test-pinned to identical output.
5. Theme import path: language.md M-2 reserves `@webster/design/...`; themes are registered under both
   `@webster/themes/<n>` and `@webster/design/themes/<n>`. Decide (spec says `@webster/design/themes/<n>`), keep
   the other as a documented alias or remove it, update templates/samples/docs.
6. Unused bootstrap defaults in `server/internal/bootstrap` (old `sites{}`; `a06.go` defaults `dm.ShareTargets`,
   `notify.FollowerSource` now that sites/share/social exist) — replace with real providers, delete dead code.
7. Dead screens in `apps/web/.../LibraryScreens.tsx` (old Stories/Bookmarks/Collections/Comments/Guestbook/Activity).

## Cross-module seams
8. `social.BlockListener` (A05) is not implemented by `dm` (A06): on block, cancel pending message requests and
   archive the blocker's conversation inside the block transaction.
9. Guestbook policy gap (ADR-0602): third parties still see entries written by an author the owner has blocked.
10. Stories in share/public (A08b): `/st/<id>`, story bundles, story short links and OG cards need the stories
    source from A05 now on main.
11. Player social counts / viewer state: player shows zero counts; wire `SocialSource` (A02 ADR-0402) to engage
    (reactions/comments summaries, bookmark state) and the feed action column to the real endpoints.
12. Player guestbook for non-profile sites should use site guestbooks (A06) instead of the owner's user guestbook.
13. `realtime.BuildRenderer` / `build.completed` frames for Studio (A06 ↔ A07), `compile.completed` consumer for
    Studio status (Studio currently polls).
14. Explore sources for businesses/products/services (A09 → `explore.Sources.AddDocSource`), so those search tabs work.
15. Feed catalog backfill for sites published before `feed_sites` existed (seed-published samples must appear).
16. Mobile: share-to-DM in the mobile share sheet; mobile attachment picker; mobile realtime everywhere.
17. In-site purchase E2E: BuyButton inside a published site → cart → checkout (needs player + business together).

## Quality / platform
18. Full-pipeline E2E required by Master Order Art. 11: edit (Studio) → compile → publish → appears in Feed →
    shared URL opens in Standalone; plus cross-account follow/friend/DM/guestbook on one merged build.
19. CI: fill the TODO-A10 E2E job; run conformance and all Playwright suites (stub + real).
20. Security review (Art. 9): authz on every route, non-public bundle/image/search/cache leakage, XSS in renderers
    (RichText, links, Open Graph), link shim, SSRF (media, OG), compile sandbox (incl. Docker non-root mode with no
    network namespace), rate limits, CSRF, WebSocket origin checks, admin audit.
21. Accessibility (axe on every service page and sample site), layout at mobile/tablet/desktop, performance budgets.
22. Media: image resizing parameters are validated but not applied; no blurhash; GIF/AVIF metadata not stripped.
23. Docs: root README (quick start), final architecture overview, test result summary, list of unfinished items.
24. **Done (final integration).** Final conformance merge (A10 W1–W5): when merging W2 (`worktree-wf_b812c803-28f-11`), resolve the add/add conflict
    on `scripts/check-op-coverage.mjs` with the W1 file (its flags are a superset of W2's). After W2 and W3 are merged,
    delete `PENDING` in that script and the pending table in docs/api/client-coverage.md, and run the CI step with
    `--strict` (verified: the merged tree has a caller for all 239 operations but the 8 allow-listed).
