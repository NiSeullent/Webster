# ADR 0871 — Web player: canvas isolation, browser text scale, viewer preferences, story views

- Status: Accepted
- Date: 2026-11-29
- Requirement: Master Order Art. 3 (가독성, 접근성 및 키보드 탐색), Art. 8 (서비스 UI와 사용자 사이트 디자인의 분리), Art. 4
  (Story), conformance gaps A8.1, A3.13, A3.12, A3.8, G3.STORY.

## Decisions

1. **The canvas root paints itself (A8.1).** `WebsterCanvas` (renderer-web) sets the site's body font
   (`theme.typography('body')`, asset fonts under their build-scoped names) and text colour as `--wv-canvas-font` /
   `--wv-canvas-color`, and ships `CANVAS_STYLES`: `.wv-canvas` font/colour, `:where(a){color:inherit}`, its own
   `:focus-visible` ring (site focus tokens) and `::selection` (site primary). The service `globals.css` rules for
   `a`, `:focus-visible` and `::selection` exclude `.wv-canvas` descendants (`:where(:not(.wv-canvas *))`, same
   specificity as before). The viewport's next-page hint inherits the canvas font; the end card stays service UI.
2. **Browser text size is the text scale (A3.13).** `browserAppearance()` moved to `@webster/viewport/web` and
   derives `textScale` from the root computed font size (`/ 16`, clamped 0.85–3). `WebsterPage` re-reads the viewer
   appearance on every host change: a text-scale change alone leaves the render tree equal, so no commit was
   published and mounted pages kept their old sizes.
3. **Single-key shortcuts are a device preference (A3.12).** j / k in the Feed follow a "Single-key shortcuts" switch
   (Settings → Appearance, `localStorage` like the service theme; on by default). FeedPlayer passes it to the
   viewport and to every session's `Viewer.singleKeyShortcuts`.
4. **Viewport meta (A3.8):** `interactive-widget=resizes-visual`; no `maximum-scale` / `user-scalable=no`.
5. **Story views (G3.STORY).** The standalone player records `recordStoryView` per story page (`page_index`) and
   `completed: true` on the last page / end card, once per page and mount, never for the owner or a signed-out viewer.
   The server keeps the privacy rules (viewers with "Story views" off are counted, not listed).
6. **Viewport signals are sent as epoch ms.** The engine clock is monotonic (`performance.now()`); the wire format is
   host epoch ms and the server rejects anything older than 7 days, so every signal was rejected and site stats
   never counted a visit. The web uploader (and, minimally, the mobile one) shift by the time origin.
7. **501 is an error.** Every module is built: the "Coming soon" branches (QueryState, share pages, ShareSheet,
   Feed source fallback) are removed; a 501 renders the regular error state.
