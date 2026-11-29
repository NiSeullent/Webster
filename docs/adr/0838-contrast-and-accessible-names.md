# ADR 0838 — Contrast pairs and accessible names fixed at the source (A10 Q1)

- Status: Accepted
- Date: 2026-11-29

## Context

The first run of the a11y suite (ADR-0837) on main reported, on almost every page: `label-content-name-mismatch`
(the brand link "W"+"WEBSTER" vs "WEBSTER home"; the header avatar link whose initials were not in "Your profile
(…)"; feed action buttons whose visible count was not in their name; story ring entries; marketplace cards whose
aria-label hid the card text; tappable site Cards named by an authored `label` instead of their text),
`color-contrast` (initials avatars `hsl(h 55% 45%)` with white text at 2.7–3.9:1; `success` on `successSoft` 4.49:1;
Studio syntax colours at 4.46:1 on the active line; sunset's `primary` on `surfaceAlt` 4.46:1 inside templates),
`definition-list`/`dlitem` (profile counters: links as `<dl>` children), `aria-required-children` (buttons inside the
Studio file `tablist`) and `scrollable-region-focusable` (the CodeMirror scroller).

## Decisions

1. **Service tokens test every drawn pair.** `@webster/ui-tokens` tests tone-on-soft (success, danger, warning,
   info, accent), secondary/tertiary/tone text on every surface, badge and inverse text at 4.5:1. Light `success`
   → `#117A3A`, `warning` → `#975600`, `textTertiary` → `#65656F`.
2. **Avatar fallback palette is a token** (`avatarColors`, `avatarColor(name)`): eight colours, each ≥ 4.5:1 with
   white. The initials are a picture of the person: drawn as generated content (`::before { content:
   attr(data-initials) }`) of a `role="img"` element named by the person, so they never become visible-but-unspoken
   text of a control. `Avatar decorative` hides it entirely inside controls that are already named.
3. **The brand mark is a graphic** (`BrandMark`, inline SVG), not a text "W".
4. **Names start with what is shown.** Feed actions: `"<label>, <count>"` with the visible label before the count.
   Cards that are links use one title link stretched over the card (`linkCard`/`cardLink`), not an `aria-label` on a
   wrapper. Renderer-web tappable containers (`Box`/`Card`/`Stack`… with `on tap`): with visible text they are named
   by that text and an authored `label` that does not start it becomes `aria-description`; without text the label
   is the name (`tapName`, renderer-web only — React Native has no label-in-name requirement).
5. **Theme rule:** the `primary` colour of every theme meets 4.5:1 as text on `surface`, `surfaceAlt` and
   `surfaceRaised` in every mode key (`packages/design/test/themes.test.ts`); `accent` is a fill colour in some themes
   (pop's yellow) and is not held to it. Sunset `primary` `#C2410C` → `#B93E0B` (4.82:1 on `surfaceAlt`, 5.59:1 for
   `onPrimary`).
6. Profile counters are a list of links (`<ul aria-label="Profile counts">`), the Studio file tabs implement the APG
   tabs pattern (arrows, roving tabindex, `tabpanel`), CodeMirror's content carries `tabindex="0"`, Studio syntax
   colours are ≥ 4.5:1 on white and on the active-line tint.

## Consequences

The suite reports no axe violation on any audited state. Changing a token or theme colour below the thresholds fails
a unit test before it reaches a page.
