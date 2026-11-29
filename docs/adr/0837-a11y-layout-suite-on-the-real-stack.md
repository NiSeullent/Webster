# ADR 0837 — Accessibility and layout suite on the real stack (A10 Q1)

- Status: Accepted
- Date: 2026-11-29
- Scope: integration backlog item 21 (a11y / layout), Master Order Art. 3 & 8

## Context

Stage B shipped screens and renderers with unit-level a11y checks (axe-core in the renderer-web jsdom tests, token
contrast tests) but nothing that looked at the assembled product: service pages with real data, sample sites and
templates compiled by the sandboxed compiler and played by the real viewport, at real device sizes.

## Decisions

1. **One Playwright suite, real server, seeded world.** `apps/web/playwright.a11y.config.ts` +
   `tests/a11y/start-api.sh` (fresh database `webster_a15_a11y`, `webster seed`, `serve`; Valkey 15, namespace
   `a15`, API 18015, web 13015). `tests/a11y/world.ts` (global setup) adds what seed does not create, through the
   public API only: a DM thread, reactions/comments (notifications), guestbook entries, a story, bookmarks, a
   collection, a short link, and one public site per official template (`createSite starter: <template>` →
   `publishSite`). Ids go to `.world.json` (git-ignored).
2. **What is audited.** Every service route (61 states incl. Studio Simple/Visual/Code/AI, share/standalone,
   embed, link shim, 404) — `service.spec.ts`; every page of the six sample sites and the ten templates in the
   player — `sites.spec.ts`; each at mobile 390×844 (touch), tablet 820×1180 (touch) and desktop 1440×900, DPR 1.
3. **Checks per state** (`audit.ts`): axe-core 4.14.1 (`@axe-core/playwright`, pinned) with the tags `wcag2a`,
   `wcag2aa`, `wcag21a`, `wcag21aa`; document horizontal overflow (`scrollingElement.scrollWidth <= innerWidth`);
   pairwise overlap of outermost visible fixed/sticky bars (dialogs, live regions and full-screen layers excluded);
   on touch projects every visible button / tab / switch / radio / menu item / control link must offer ≥ 44 × 44 CSS
   px, counting an absolutely positioned `::before`/`::after` hit area (renderer-web `.wv-hit`). Links inside running
   text (`p`, inline) are exempt (WCAG 2.5.8 inline exception). A screenshot of every state is written to
   `tests/screenshots/a11y-<project>-<state>.png`; findings per state to `tests/a11y/.results/*.json`.
4. **Keyboard and AT behaviour** is a separate spec (`keyboard.spec.ts`, desktop): viewport keyboard paging
   (viewport.md §4.3), focus to the new page's heading (V-11.3), the polite announcement (V-11.4), the skip control
   (V-11.5), the service skip link, focus to `main` on client navigation, Tab containment and focus restoration of the
   share sheet, focus rings on every focusable shell control, and reduced motion (V-8.6, recorded Web Animations).
5. Findings are fixed at the producing layer (tokens, `@/ui` components, renderer-web/native, runtime), never by
   excluding rules or nodes from axe. The suite has no axe exclusions.

## Consequences

- A11y regressions in any page, sample or template fail one named test with every finding listed.
- The suite needs the CLI built (`pnpm turbo run build --filter=@webster/cli`) and ~5 min on 2 workers.
- Dark mode and forced colours are not audited by axe here (light scheme only); see the A10 status gaps.
