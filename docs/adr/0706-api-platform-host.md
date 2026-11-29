# ADR 0706 — createApiPlatformHost: one PlatformHost for web and mobile

- Status: Accepted
- Date: 2026-11-29
- Owner: A08a

## Decision

`@webster/sdk/platform-host` exports `createApiPlatformHost({ api, ui, getSiteContext, getViewer, getPublicSite, … })`
implementing `PlatformHost` (packages/wir/src/host.ts) exactly per runtime.md §7:

- All 17 actions per the §7.6 table (operation, snake_case body, `via_site_id`/`via_build_id`, fresh `Idempotency-Key`
  per invoke, result data mapping such as `item_count → itemCount`). Engagement targets: `site` → `site` (or `story` in a
  story site), `page` → the `pag_` id of `PublicSite.pages[key = SiteContext.pageId]`.
- §7.1 obligations: `gesture_required`, host-side argument re-validation (§7.3 limits, id patterns, no extra keys),
  auth re-check at call time with the sign-in prompt (`ui.requestSignIn`), a 401 on an auth-required action → sign-in and
  one retry with the same key, client throttle 10 / 10 s, toasts 1 / s with ≤ 3 queued and clamped durations.
- §7.4 modes: `preview` → in-memory fake with `simulated: true` (and `ui.onSimulated`), `embed` → hand-off to
  `https://<host>/s/<siteId>?intent=<action>` with `code: 'handoff'`.
- §7.5 URL policy (`checkUrl`, `routeWebsterPath`, `registrableDomain`): only `https http mailto tel webster`, no userinfo,
  ≤ 2048; WEBSTER URLs route in-app, everything else goes through `ui.confirmExternalUrl`.
- Error mapping R-7.6 with `API_ERROR_TO_PLATFORM_ERROR`; other backend codes pass through (`out_of_stock`).
  **Addition:** HTTP 501 (a server module that is not built yet) maps to `unavailable`.
- Everything visual is a callback (`PlatformHostUi`); web wires it in `apps/web/src/player/useWebPlatformHost.ts`.

## Consequences

The mapping is tested once (`packages/sdk/test/platform-host.test.ts`, every action against the contract stub) and
shared by both apps; the runtime (A02) and player (A08b) only see `PlatformHost`.
