# ADR 0839 — Touch targets and modal focus containment (A10 Q1)

- Status: Accepted
- Date: 2026-11-29

## Context

On the touch projects the layout checks (ADR-0837) found service controls below the `layout.minTouchTarget` of
44 px: `Button sm/md` (32/40 px), `IconButton sm` (32), the segmented control (34), switches (30), the page header
back link (40), brand and sign-in links (32–38), engage reaction/tool buttons (36), author and owner links (22–24),
the link interstitial buttons (42), the feed owner avatar link (32), every dense Studio control (file tabs, layer
tree, server-check chip, back link: 23–36), standalone site `Link`s (22). The keyboard spec found that Tab past the
last control of the share sheet (native modal `<dialog>`) left the document, and the Gallery viewer had no Tab
containment and no focus restoration.

## Decisions

1. **Coarse pointers get 44 px.** Service components keep their dense desktop metrics for fine pointers and switch to
   `var(--wui-layout-min-touch-target)` under `@media (pointer: coarse)` (Button, IconButton, SegmentedControl,
   engage, Studio). Chrome controls that are 44 px everywhere (brand, sign-in, back, interstitial buttons, owner
   avatar link) do so unconditionally. The switch draws its 50 × 30 track inside a 64 × 44 target (transparent
   border, `background-clip: padding-box`); its off track uses `textTertiary` (≥ 3:1, WCAG 1.4.11).
2. **Site content keeps its layout and gains a hit area.** Renderer-web standalone `Link` joins `.wv-hit`
   (`::before` of `max(100%, --wv-touch)` centred on the control), as buttons and tappable containers already did.
   The layout check counts such pseudo-element hit areas.
3. **Modal layers wrap Tab.** `@/ui` `Sheet` wraps Tab / Shift+Tab between its first and last focusable element
   (the native `showModal()` already makes the page inert and restores focus on close). Renderer-web exports
   `trapTab`; the Gallery viewer uses it and returns focus to the control that opened it.
4. **One Tab-stop definition (Q1 review).** The first selector knew only buttons, links and fields, so a Gallery
   viewer showing a Video had Close as first and last stop: the `<video controls>` was unreachable and Tab from it
   left the modal. Renderer-web `TABBABLE` / `tabbables(root)` list every sequentially focusable element (also
   `audio[controls]`, `video[controls]`, `details > summary`, `iframe`, editing hosts, `tabindex ≥ 0`; minus
   disabled, `tabindex < 0`, inert/hidden and — where the engine has `checkVisibility` — invisible ones). `trapTab`
   uses it and pulls focus that is outside the layer back in; the site `Sheet` (navigation.tsx) now uses `trapTab`
   instead of its own copy, and `@/ui` `Sheet` uses `tabbables`.

## Consequences

Every primary action in the audited states is ≥ 44 × 44 px on touch devices; desktop density is unchanged.
