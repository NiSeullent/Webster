# Webster Design — Normative Specification

Status: **Contract v1.0** · Owner: design/viewport/runtime contract author ·
Implementers: `packages/design` (A03), `packages/wview-lang` (A01, grammar + diagnostics),
`packages/runtime`, `packages/renderer-web`, `packages/renderer-native` (A02), apps (A04/A08).
Related: [`viewport.md`](./viewport.md), [`runtime.md`](./runtime.md), `packages/wir/src/host.ts`,
ADR [0200](../adr/0200-design-mode-layering-and-identity.md), ADR [0203](../adr/0203-canvas-column-and-canvas-units.md).

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used as in RFC 2119.
"Logical px" (`px`) means CSS px on the web, points on iOS and dp on Android.

---

## 1. Scope

This document defines:

1. the separation between the WEBSTER **service UI** design system and **user-site designs** (§2);
2. design tokens: categories, value types, naming and references (§3);
3. the semantics of `.wdesign` files: inheritance, modes, aliasing, functions, units, cycle detection (§4);
4. the complete built-in theme `base` (§5) and the typography scale (§6);
5. readability and contrast rules enforced by the compiler (§7);
6. resolution into the WIR design section and runtime mode selection (§8, §9);
7. the site canvas on phones, tablets and desktop (§10, §11);
8. motion and reduced motion (§12), assets and images (§13);
9. the guarantees that let every site keep its own visual identity (§14);
10. the design diagnostics range `WV4001`–`WV4099` (§15).

The grammar of `.wdesign` is owned by `docs/spec/language.md`. Where this document shows
syntax it is illustrative; where it states meaning it is normative.

---

## 2. Two design systems (Master Order Art. 8)

WEBSTER has exactly two, strictly separated, design systems.

| | Service UI design system | User-site design |
|---|---|---|
| Purpose | WEBSTER's own chrome: feed bar, navigation, sheets (comments, guestbook, share, collection picker, sign-in, checkout, booking confirmation), toasts, link-safety interstitial, Studio | The content of one site, inside the site canvas |
| Source | `@webster/design` → `service` export (TS tokens, namespace `wui.*`) | `.wdesign` files of the site project, extending `base` |
| Authored by | WEBSTER | The site author |
| Changes | With each app release | Frozen into each published build (§14) |
| Addressable from Webster View | **No** | Yes, via `$category.name` |

Normative rules:

- **D-2.1** Service UI tokens MUST NOT be addressable from any Webster View file. A reference such as
  `$wui.color.primary` is an unknown-category error (`WV4006`).
- **D-2.2** Site tokens MUST NOT style anything outside the site canvas, with the single exception of the
  ambient backdrop derivation (§10.3).
- **D-2.3** UI the host renders *on behalf of* a site, such as toasts from the `toast` statement, sheets opened
  by `invoke`, the share sheet, the link interstitial or the sign-in prompt, MUST use the service UI design system. A site
  MUST NOT be able to restyle these. This keeps system surfaces recognisable and prevents spoofing.
- **D-2.4** Service chrome MUST NOT restyle site content. The host may change how a site is presented only through the
  accessibility adaptations of §14.2.
- **D-2.5** `packages/design` MUST export the two systems from separate entry points
  (`@webster/design/site`, which contains the resolved `base`, mode-table utilities, contrast utilities and the font
  catalog, and `@webster/design/service`). Renderers of site content MUST import only `@webster/design/site`.
- **D-2.6** Design *resolution* (§4, §7, §8) has exactly one implementation: the compiler (`packages/wview-lang`),
  which also owns the `base` source (`packages/wview-lang/stdlib/base.wdesign`). `packages/design` owns the theme
  library sources (`themes/*.wdesign`, imported as `@webster/design/themes/<name>`, language.md M-2) and ships the
  compiler's resolved output for `base` and every theme, pinned equal to a fresh compile by its tests (ADR-0800).

---

## 3. Tokens

### 3.1 Categories and value types

The token categories are a closed set. A token's category fixes its value type.

| Category | Value type | Accepted literal forms in `.wdesign` | Range / constraints | WIR encoding |
|---|---|---|---|---|
| `color` | color | `#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`, `transparent`, `alpha(c, a)`, `mix(c1, c2, t)`, reference | sRGB only | `ColorValue` with `hex` = `#RRGGBBAA` (uppercase) |
| `space` | length | `<n>px`, `0` | 0 ≤ n ≤ 1000 | `LengthValue` unit `px` |
| `radius` | length | `<n>px`, `0` | 0 ≤ n ≤ 999 (999 = fully rounded) | `LengthValue` unit `px` |
| `size` | length | `<n>px`, `0` | 0 ≤ n ≤ 2000 | `LengthValue` unit `px` |
| `font` | font stack | `"Family"` or `["A", "B", ...]` | 1–4 families | list of strings |
| `type` | typography | record (§3.4) | see §6 | `TypographyRecord` |
| `shadow` | shadow | record, list of up to 4 records, or `none` | see §3.4 | list of `ShadowLayerRecord` (`none` = `[]`) |
| `motion` | duration **or** easing | `<n>ms`, `<n>s`, `linear`, `cubic-bezier(x1, y1, x2, y2)` | 0 ≤ duration ≤ 10 000 ms; x1, x2 ∈ [0, 1] | `DurationValue` (integer ms) or canonical easing string |
| `opacity` | number | `<n>` with 0 ≤ n ≤ 1, or `<n>%` | 0–1 | number (percent ÷ 100) |
| `z` | integer | `<n>` | 0 ≤ n ≤ 999 | number |

- **D-3.1** Lengths in tokens MUST use `px` (or a bare `0`). `%`, `vw`, `vh`, `fr` and `em` are not allowed in
  tokens, except `em` in `type.*.tracking`. Any other unit is `WV4008`. Values may have up to 2 fractional
  digits. Renderers round to device pixels.
- **D-3.2** Values outside the range column are `WV4009` (error). Negative `spread`, `x` and `y` are allowed in shadow
  layers. Negative `blur` is not.
- **D-3.3** A `motion` token is either a duration or an easing, never both. The value type is fixed by the
  token's first definition in the extends chain. Redefining it with the other kind is `WV4002`.
- **D-3.4** Canonical forms in WIR: colors are uppercase `#RRGGBBAA` (`#F0A` becomes `#FF00AAFF`); durations
  are integer ms (`0.25s` becomes `250`); easings are `linear` or `cubic-bezier(a,b,c,d)` with numbers printed in
  shortest round-trip form and no spaces.

### 3.2 Names and references

- **D-3.5** Token names match `[a-z][A-Za-z0-9]*` (lowerCamelCase). The flat key is `category.name`, for example
  `color.onPrimary`.
- **D-3.6** Any Webster View file (`.wview`, `.wcomp`, `.wtemplate`, `.wdesign`) references a token as
  `$category.name`. Composite members are addressable as `$type.h1.size`, `$shadow.card.0.color` (list index)
  and `$type.body.family`.
- **D-3.7** An unknown token is `WV4001`. A reference whose value type does not fit the use site is `WV4002`.
  Cross-category references are allowed when the value types match. For example `size.touch: $space.xxl` is
  legal because both are lengths. `type.body.family: $font.body` is legal because the slot expects a font stack.
- **D-3.8** Outside `.wdesign`, token references MUST stay **symbolic** in WIR (a token reference node keyed by
  `category.name`), so the runtime can switch modes without recompiling. The compiler MAY inline a reference
  whose resolved value is identical in every emitted mode table.
- **D-3.9** A design MAY introduce new token names in any existing category. It MUST NOT introduce new categories
  (`WV4006`).

### 3.3 Color functions

| Function | Meaning |
|---|---|
| `alpha(c, a)` | `c` with alpha replaced by `a` (0–1 or `%`). |
| `mix(c1, c2, t)` | Per-channel linear interpolation in **gamma-encoded sRGB**, alpha included: `round(c1·(1−t) + c2·t)` per 8-bit channel, `t` ∈ [0, 1]. |

Arguments may be literals or references. Functions are evaluated at compile time during alias resolution
(§8). The result is always a literal color in WIR.

### 3.4 Composite values

**Typography record** (`type.*`):

| Field | Type | Required | Default | Constraint |
|---|---|---|---|---|
| `family` | font stack or `$font.*` | yes | — | — |
| `size` | length px | yes | — | 8–160 px |
| `weight` | integer | no | 400 | 100–900, multiple of 100 |
| `line` | number (multiplier) or px | no | 1.4 | px values are converted to a multiplier `px / size` (3 decimals) |
| `tracking` | `em` or `px` | no | `0em` | −0.1em – 0.3em (or the px equivalent) |
| `italic` | bool | no | `false` | — |

**Shadow layer record** (`shadow.*`): `x`, `y`, `blur`, `spread` (px, all required except `spread`, which defaults
to `0px`) and `color` (color, required). A shadow token is one layer, a list of up to 4 layers (painted first to
last, the first on top), or `none`.

---

## 4. `.wdesign` semantics

### 4.1 Structure

```wdesign
webster 1.0

import design Brand from "./brand.wdesign"     // optional; .wdesign may import other designs

design Sunset extends base {
  color { primary: #FF5A36, onPrimary: #FFFFFF, surface: #FFF8F2, onSurface: #1C1B1A,
          muted: #8A817C, accent: $color.primary }
  space { xs: 4px, sm: 8px, md: 16px, lg: 24px, xl: 40px }
  radius { sm: 6px, md: 14px, full: 999px }
  font { body: "Inter", display: "Fraunces" }
  type { body: { family: $font.body, size: 16px, weight: 400, line: 1.5 },
         h1:   { family: $font.display, size: 40px, weight: 700, line: 1.1 } }
  shadow { card: { x: 0px, y: 4px, blur: 20px, spread: 0px, color: #00000014 } }
  motion { fast: 120ms, base: 220ms, slow: 400ms }
  mode dark { color { surface: #121110, onSurface: #F4EEE9 } }
}
```

- **D-4.1** A file MAY declare several designs. Design names are unique per project (`WV4007` on collision).
- **D-4.2** Category blocks at the top level of a design body hold **base values**. `mode <name> { ... }`
  blocks hold **mode overrides**, and may contain any category block. Mode blocks do not nest.
- **D-4.3** A token defined twice in the same scope (the same design and the same mode block) is `WV4010`.
- **D-4.4** A mode override for a token that has no base value anywhere in the chain is `WV4011`. Modes override;
  they do not introduce tokens.
- **D-4.5** Values in `.wdesign` are compile-time constants: literals, token references and the functions of §3.3.
  State, constants, parameters and expressions are not allowed (`WV4008`).

### 4.2 Inheritance (`extends`)

- **D-4.6** Every design has exactly one parent. `extends` defaults to `base` when omitted. `base` is built in,
  shipped by `@webster/design/site`, and never needs to be imported. The chain is linearised from root to leaf:
  `[base, D1, …, Dn]`.
- **D-4.7** The maximum chain length is 8 including `base`. An `extends` cycle, an unknown parent or an
  over-long chain is `WV4007`.
- **D-4.8** **Base values merge leaf-wins.** For each token `t`, `owner(t)` is the most derived design in the
  chain that defines `t` as a base value.
- **D-4.9** A site without `design:` uses `base`. If the site's template declares a design and the site declares one
  as well, the site's design wins. It MAY extend the template's design.

### 4.3 Modes

The mode names are a closed set: `light`, `dark` (the **color schemes**) and `highContrast` (an
**accessibility layer** applied on top of either scheme). Any other mode name is `WV4005`.

- **D-4.10 Scheme overrides follow ownership.** For a scheme `m` ∈ {`light`, `dark`}, the override of token `t`
  comes from the most derived design `E` that defines `t` inside `mode m` **and** that is `owner(t)` or a
  descendant of it. Scheme overrides declared by ancestors of `owner(t)` are discarded.
  *Rationale:* when an author restyles `muted`, they get their own `muted` in dark mode too, not base's dark grey
  that was designed for a different palette (ADR 0200).
- **D-4.11 The highContrast layer is always inherited.** For `highContrast`, the override of `t` comes from the
  most derived design in the whole chain that defines `t` inside `mode highContrast`, regardless of ownership.
  `base` defines its highContrast layer only through aliases (§5.1.3), so it adapts to any palette.
- **D-4.12 Dark support.** A resolved design *supports dark* iff every design in the chain that is `owner(t)` of
  at least one `color` token declares a `mode dark` block. An empty `mode dark {}` counts: it means "my colors
  are fine in dark as they are". A design that supports no dark mode is light-only. The compiler emits `WV4040` (info),
  and dark viewers see the light tables (§9).
- **D-4.13** `mode light { … }` is legal and applies to the light scheme only (both `light` and `highContrast`
  tables).

### 4.4 Aliasing and late binding

- **D-4.14** References inside `.wdesign` are **late-bound**. They resolve against the *final layered table of
  the mode being resolved*, not against the table of the design that wrote them. Example: `base` defines
  `link: $color.primary` (not literally, see §5.1). A child that overrides `primary` also changes `link`.
- **D-4.15** Aliases are resolved separately for each emitted mode key (§8.2), because layering differs per key.
- **D-4.16 Cycle detection.** Resolution is a depth-first traversal with a visiting set. Reaching a token that is
  currently being visited is `WV4003` (error), reported once per distinct cycle with the full path
  (`color.a → color.b → color.a`) at the source span of the first reference of the cycle in source order. A
  chain of more than 16 reference hops is `WV4004`. Tokens on an erroneous path resolve to the base theme's
  value of the same key if one exists, otherwise to the category's zero value (`#00000000`, `0px`, `0ms`, `0`,
  `[]`), so later diagnostics can continue.

### 4.5 Fonts

- **D-4.17** A family is valid when it is in the **Webster font catalog** (`@webster/design/site` →
  `fonts/catalog.json`, served by the platform) or is provided by a project font asset (woff2/otf/ttf, declared via
  `asset("file.woff2")` in a `font` token, for example `display: asset("Brand.woff2")`). Any other family is
  `WV4035` (warning). It renders with the fallback stack.
- **D-4.18** Renderers append a platform fallback stack to every resolved stack. The fallback is not part of WIR:
  - Web: `system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif`
    (`ui-monospace, "SFMono-Regular", Menlo, monospace` for stacks whose first family is monospaced in the catalog).
  - iOS: the system font (SF Pro + Apple SD Gothic Neo).
  - Android: Roboto + Noto Sans CJK KR.
- **D-4.19** Project font assets are registered under a scoped family name `wv-<buildId>-<family>`, so two sites
  in the feed cannot collide. Catalog fonts are shared. In WIR, a `font` token defined with `asset("Brand.woff2")` resolves to
  the family stack `["Brand"]` (the file's base name without extension), and `design.fonts` carries
  `{ family: "Brand", source: "asset", ref: <asset id> }`. The scoped name is applied by the renderer when it registers the
  font face; it is never stored in WIR, so the build's `contentHash` does not depend on the build id.
- **D-4.20** Font loading: block ≤ 100 ms, then the fallback is shown. A font that is not ready within 1 500 ms
  is not swapped in for that page view, to avoid reflow while reading. The next page uses it.

---

## 5. The built-in `base` theme (complete)

`base` is versioned with the language major (`base@1`). Its values below are normative. `@webster/design/site`
MUST ship exactly these values, and the conformance suite MUST pin them.

### 5.1 `color`

#### 5.1.1 Base values (= light)

| Token | Light | Dark override | Role |
|---|---|---|---|
| `primary` | `#3451D1` | `#9AAEFF` | brand / primary actions |
| `onPrimary` | `#FFFFFF` | `#0E1A52` | text/icons on primary |
| `secondary` | `#4A4E5A` | `#C5C8D2` | secondary actions |
| `onSecondary` | `#FFFFFF` | `#1E2028` | |
| `accent` | `#C2410C` | `#FF9A6B` | highlights |
| `onAccent` | `#FFFFFF` | `#3A1200` | |
| `surface` | `#FFFFFF` | `#121214` | page / section background |
| `onSurface` | `#17171A` | `#F2F2F5` | body text |
| `surfaceAlt` | `#F4F4F6` | `#1B1B1F` | alternating sections |
| `onSurfaceAlt` | `#17171A` | `#F2F2F5` | |
| `surfaceRaised` | `#FFFFFF` | `#232328` | cards, inline sheets |
| `onSurfaceRaised` | `#17171A` | `#F2F2F5` | |
| `muted` | `#5C5E66` | `#A6A8B1` | secondary text |
| `outline` | `#8A8C95` | `#6F717B` | input borders, meaningful strokes |
| `divider` | `#E4E4E8` | `#2C2C32` | decorative separators (no contrast requirement) |
| `link` | `#3451D1` | `#9AAEFF` | inline links |
| `focus` | `#3451D1` | `#9AAEFF` | focus ring |
| `success` | `#1E7A3A` | `#62C985` | |
| `onSuccess` | `#FFFFFF` | `#04230F` | |
| `warning` | `#F2B200` | `#FFCC4D` | |
| `onWarning` | `#231A00` | `#2A1F00` | |
| `danger` | `#C3262C` | `#FF8E8E` | errors, destructive |
| `onDanger` | `#FFFFFF` | `#3D0004` | |
| `info` | `#1B66C9` | `#82B6FF` | |
| `onInfo` | `#FFFFFF` | `#00204A` | |
| `overlay` | `#0000008C` | `#000000B3` | scrims over images / media |
| `shadow` | `#0000001F` | `#00000066` | shadow base color |
| `transparent` | `#00000000` | — | |

`link` and `focus` are written as literals, not aliases, so that `base` resolves identically on its own. A
derived design that wants them to follow its primary writes `link: $color.primary`.

All pairs of §7.2 pass in both schemes. The ratios were verified with the WCAG 2.x formula: light text pairs
5.18–17.89, dark 6.60–16.75, and non-text pairs ≥ 3.05.

#### 5.1.2 Dark

The "Dark override" column above is `base`'s `mode dark { color { … } }`. `base` declares no other dark overrides.

#### 5.1.3 highContrast layer (aliases only)

```wdesign
mode highContrast {
  color {
    muted: $color.onSurface, link: $color.onSurface,
    surfaceAlt: $color.surface, onSurfaceAlt: $color.onSurface,
    surfaceRaised: $color.surface, onSurfaceRaised: $color.onSurface,
    outline: $color.onSurface, divider: $color.onSurface, focus: $color.onSurface
  }
}
```

Renderer obligations when the active key contains `highContrast`: links MUST be underlined, raised surfaces
(cards, inputs, chips) MUST draw a 1 px `color.outline` border, and the focus ring MUST be at least 3 px.

### 5.2 `space`

| `none` | `xxs` | `xs` | `sm` | `md` | `lg` | `xl` | `xxl` | `gutter` | `section` |
|---|---|---|---|---|---|---|---|---|---|
| 0px | 2px | 4px | 8px | 16px | 24px | 40px | 64px | 20px | 48px |

`gutter` is the default horizontal content padding of `Section`. `section` is the default vertical padding of a
`Section` that is not `fill: viewport`.

### 5.3 `radius`

| `none` | `xs` | `sm` | `md` | `lg` | `xl` | `full` |
|---|---|---|---|---|---|---|
| 0px | 4px | 6px | 14px | 20px | 28px | 999px |

Renderers clamp any radius to half of the element's shorter side.

### 5.4 `size`

| Token | Value | Use |
|---|---|---|
| `hairline` | 1px | dividers |
| `border` | 1px | outlines |
| `focusRing` | 2px | focus ring width (renderers draw ≥ 3px when the key contains highContrast, §5.1.3; not a token override) |
| `iconSm` / `iconMd` / `iconLg` | 16px / 20px / 24px | icons |
| `avatarXs` / `avatarSm` / `avatarMd` / `avatarLg` / `avatarXl` | 24 / 32 / 48 / 72 / 112 px | `Avatar(size: xs…xl)` |
| `touch` | 44px | minimum hit target (renderers enforce via hit slop) |
| `control` | 48px | default button / field height |

### 5.5 `font`

| `body` | `display` | `mono` |
|---|---|---|
| `"Pretendard"` | `"Pretendard"` | `"JetBrains Mono"` |

All three are in the font catalog. Pretendard covers Hangul and Latin.

### 5.6 `type`

See §6.1. All `base` type tokens reference `$font.body`, `$font.display` or `$font.mono`.

### 5.7 `shadow`

| Token | Layers |
|---|---|
| `none` | `none` |
| `sm` | `{ x: 0px, y: 1px, blur: 3px, spread: 0px, color: $color.shadow }` |
| `card` | `{ x: 0px, y: 4px, blur: 20px, spread: 0px, color: $color.shadow }` |
| `lg` | `[{ x: 0px, y: 12px, blur: 32px, spread: -4px, color: $color.shadow }, { x: 0px, y: 2px, blur: 6px, spread: 0px, color: $color.shadow }]` |
| `overlay` | `{ x: 0px, y: 24px, blur: 48px, spread: 0px, color: $color.shadow }` |

Because the layers reference `$color.shadow`, shadows darken automatically in dark mode (late binding).

### 5.8 `motion`

| Token | Value |
|---|---|
| `instant` | 0ms |
| `fast` | 120ms |
| `base` | 220ms |
| `slow` | 400ms |
| `page` | 320ms (page transition, viewport.md §8) |
| `easeStandard` | `cubic-bezier(0.2,0,0,1)` |
| `easeEnter` | `cubic-bezier(0,0,0,1)` |
| `easeExit` | `cubic-bezier(0.3,0,1,1)` |
| `easeLinear` | `linear` |

### 5.9 `opacity`

| `disabled` | `muted` | `hover` | `pressed` | `scrim` |
|---|---|---|---|---|
| 0.38 | 0.64 | 0.08 | 0.12 | 0.55 |

### 5.10 `z`

| `base` | `raised` | `sticky` | `overlay` | `top` |
|---|---|---|---|---|
| 0 | 10 | 100 | 500 | 900 |

- **D-5.1** `z` values apply only *inside the canvas*. Host chrome is always above the whole canvas, whatever the
  value. The ceiling of 999 is enforced by `WV4009`.

---

## 6. Typography

### 6.1 Scale (base)

The modular scale has a 16 px body and a ratio of about 1.25.

| Token | Family | Size | Weight | Line | Tracking | Role class |
|---|---|---|---|---|---|---|
| `display` | `$font.display` | 52px | 800 | 1.05 | −0.02em | heading |
| `h1` | `$font.display` | 40px | 700 | 1.1 | −0.015em | heading |
| `h2` | `$font.display` | 30px | 700 | 1.2 | −0.01em | heading |
| `h3` | `$font.display` | 24px | 600 | 1.25 | 0em | heading |
| `h4` | `$font.body` | 20px | 600 | 1.3 | 0em | heading |
| `lead` | `$font.body` | 18px | 400 | 1.5 | 0em | body |
| `body` | `$font.body` | 16px | 400 | 1.5 | 0em | body |
| `bodySm` | `$font.body` | 14px | 400 | 1.45 | 0em | body |
| `label` | `$font.body` | 14px | 600 | 1.3 | 0.01em | ui |
| `caption` | `$font.body` | 12px | 400 | 1.4 | 0.01em | ui |
| `code` | `$font.mono` | 14px | 400 | 1.5 | 0em | body |

- **D-6.1** `Heading(level: n)` uses `type.h<n>` for n = 1…4. Levels 5 and 6 use `type.h4`. `Text(variant: v)` uses
  `type.<v>`. The component mapping is owned by `packages/components`, but these token names are fixed.
- **D-6.2 Role classes.** A type token's role class is the one in the table for the `base` names. A user-defined
  type token is classified as **heading** if its name starts with `h` followed by a digit or is `display`/`title`,
  **ui** if its name is `label`, `caption`, `overline`, `badge` or ends with `Label`, and **body** otherwise.

### 6.2 Text scaling

The viewer's OS text size (`ViewerAppearance.textScale`, from Dynamic Type, Android font scale or the browser default
font size ÷ 16) is applied by renderers with a size-dependent damping factor, identically on every platform:

```
s'   = clamp(textScale, 0.85, 3.0)
k(s) = 1                       if s ≤ 20
       1 − 0.5·(s − 20)/20     if 20 < s < 40
       0.5                     if s ≥ 40
effectiveSize(s) = s · (1 + (s' − 1) · k(s))
```

- **D-6.3** Renderers MUST disable platform auto-scaling (React Native `allowFontScaling={false}`, no
  `-webkit-text-size-adjust` inflation) and apply this formula themselves. Line height stays a multiplier.
- **D-6.4** Text scaling MUST NOT be blocked by the site. Layout components MUST let text wrap and grow. Text is
  never truncated by default when scaling, unless the author asked for `lines: n`.

---

## 7. Readability and contrast rules (compiler)

The compiler checks the resolved tables of every **emitted** mode key (§8.2) at textScale = 1.

### 7.1 Size and leading

| Rule | Condition | Diagnostic |
|---|---|---|
| Body text size | `type.*` of role *body* with size < 14px | `WV4030` warning |
| Any text size | any `type.*` < 12px, or a literal text size < 12px at a use site | `WV4031` warning |
| Hard minimum | any text size < 10px | `WV4032` error |
| Body leading | role *body* with `line` < 1.3 | `WV4033` warning |
| Hard leading minimum | any `line` < 1.0 | `WV4034` error |

The 14px rule applies to the effective size at textScale 1. Viewers who choose a smaller OS text size
(s' < 1) are respected and not checked.

### 7.2 Contrast pairs

Contrast is the WCAG 2.x ratio `(L1 + 0.05) / (L2 + 0.05)`, compared **unrounded** (4.499 fails 4.5).

The **text pairs** are:

1. `(onX, X)` for every pair of color tokens where `X` exists and `onX` = `"on"` + UpperCamel(`X`) exists. This
   includes user-defined tokens (`brand` / `onBrand`). In `base` these are primary, secondary, accent, surface,
   surfaceAlt, surfaceRaised, success, warning, danger and info.
2. `(muted, S)`, `(link, S)` and `(danger, S)` for `S` ∈ {`surface`, `surfaceAlt`, `surfaceRaised`}.

The **content pairs** (body text, held to AAA in highContrast) are `(onSurface, surface)`, `(onSurfaceAlt, surfaceAlt)`,
`(onSurfaceRaised, surfaceRaised)`, and `(muted, S)` and `(link, S)` for the three surfaces. Status colors such as `danger`
on surfaces are not content pairs.

The **non-text pairs** are `(outline, S)` and `(focus, S)` for the same surfaces.

| Check | Threshold | Diagnostic |
|---|---|---|
| Text pair, any mode key | < 4.5:1 | `WV4020` warning |
| Text pair, any mode key | < 3:1 | `WV4021` **error** |
| Content pair, mode keys containing `highContrast` | < 7:1 | `WV4020` warning (message names AAA) |
| Non-text pair | < 3:1 | `WV4022` warning |
| Use site with statically known foreground and background (literal colors or tokens, for example `Text(color: …)` inside `Section(background: …)`) | < 4.5:1 / < 3:1 | `WV4023` warning / error |
| Text placed over an image or video background without a scrim (`overlay` color or `scrim` prop) | — | `WV4024` warning |

- **D-7.1 Alpha.** A foreground with alpha < 1 is composited over its background first. A background with alpha < 1 is
  composited over `color.surface` of the same key. If the background is `surface` itself, it is composited over
  `#FFFFFF` for light keys and `#000000` for dark keys.
- **D-7.2** The diagnostic message MUST name the mode key, both tokens, both resolved colors and the ratio with two
  decimals, for example: `WV4020 [light] color.onPrimary #FFFFFFFF on color.primary #FF5A36FF: 3.10:1 < 4.5:1`.
- **D-7.3** Errors from §7 block publishing. Studio preview still renders, with the errors shown.

**Worked example (the shared-facts `Sunset` design):**

- light: `onPrimary`/`primary` = 3.10, giving `WV4020`. `muted`/`surface` (`#8A817C` on `#FFF8F2`) = 3.62, giving `WV4020`.
- dark: `onSurface`/`surface` = 16.39 passes. `muted` is owned by Sunset, which has no dark override for it, so per D-4.10
  `#8A817C` stays and is checked on `#121110`: 4.95 passes. `onPrimary`/`primary` gives `WV4020` again.
- highContrast: `muted` becomes Sunset's `onSurface` (D-4.11) and passes. The colored-container pair
  `onPrimary`/`primary` stays at the 4.5 threshold and gives `WV4020`.

---

## 8. Resolution into WIR

### 8.1 Algorithm

```
input: design D (or base), site colorMode lock
chain  := linearise(D)                      // [base, …, D]
B      := merge base values over chain      // leaf wins; owner(t) recorded
Sm[t]  := for m in {light, dark}: per D-4.10
H[t]   := per D-4.11
supportsDark := per D-4.12
keys   := ["light", "highContrast"] + (supportsDark ? ["dark", "dark+highContrast"] : [])
for k in keys:
    raw_k      := B ⊕ (k has "dark" ? S_dark : S_light) ⊕ (k has "highContrast" ? H : ∅)
    resolved_k := resolveAliases(raw_k)     // late binding, cycle detection, functions, canonicalisation
tokens := resolved_light                    // complete table
modes[k] := { t ↦ v | v = resolved_k[t] ≠ resolved_light[t] }   for k ≠ "light"   (sparse)
run §7 checks on resolved_k for every k
```

`⊕` is a key-wise override. Equality of values is structural equality of the canonical encodings.

### 8.2 WIR design section

The WIR document carries the design as follows. The shape below is normative for this field set; the enclosing
document is defined by `packages/wir/src/types.ts`.

```json
{
  "design": {
    "name": "Sunset",
    "chain": ["base", "Sunset"],
    "baseVersion": "1.0",
    "supports": { "dark": true },
    "colorMode": "auto",
    "tokens": {
      "color.accent":  { "$t": "color", "hex": "#FF5A36FF" },
      "color.primary": { "$t": "color", "hex": "#FF5A36FF" },
      "motion.easeStandard": "cubic-bezier(0.2,0,0,1)",
      "motion.page": { "$t": "duration", "ms": 320 },
      "space.md": { "$t": "length", "value": 16, "unit": "px" },
      "type.body": { "family": ["Inter"], "size": { "$t": "length", "value": 16, "unit": "px" },
                     "weight": 400, "line": 1.5, "tracking": { "$t": "length", "value": 0, "unit": "em" },
                     "italic": false },
      "shadow.card": [ { "x": {"$t":"length","value":0,"unit":"px"}, "y": {"$t":"length","value":4,"unit":"px"},
                         "blur": {"$t":"length","value":20,"unit":"px"}, "spread": {"$t":"length","value":0,"unit":"px"},
                         "color": {"$t":"color","hex":"#00000014"} } ],
      "opacity.disabled": 0.38,
      "z.overlay": 500
    },
    "modes": {
      "dark": { "color.surface": { "$t": "color", "hex": "#121110FF" }, "color.onSurface": { "$t": "color", "hex": "#F4EEE9FF" } },
      "highContrast": { "color.muted": { "$t": "color", "hex": "#1C1B1AFF" } },
      "dark+highContrast": { "color.muted": { "$t": "color", "hex": "#F4EEE9FF" } }
    },
    "fonts": [
      { "family": "Inter", "source": "catalog", "weights": [400, 600], "italic": false },
      { "family": "Fraunces", "source": "catalog", "weights": [600, 700, 800], "italic": false },
      { "family": "JetBrains Mono", "source": "catalog", "weights": [400], "italic": false }
    ]
  }
}
```

- **D-8.1** `tokens` MUST contain every token of the resolved chain, `base` included, keyed `category.name`, with
  values in the canonical encodings of §3.1. Values carry no `token` field. Keys are sorted (canonical JSON).
- **D-8.2** `modes` contains only the keys emitted per §8.1, and only entries that differ from `tokens`. When `supports.dark` is
  false, `dark` and `dark+highContrast` are absent.
- **D-8.3** `fonts` lists every family that appears first in a resolved `type.*` stack across all mode keys, with the
  weights and italics actually used. `source` is `"catalog"` or `"asset"` (then `"ref": "ast_…"`). Renderers preload
  exactly these.
- **D-8.4** `colorMode` is copied from `site { colorMode: auto | light | dark }` (default `auto`).
  `colorMode: dark` on a design without dark support is `WV4041` (warning), and the site renders light.

---

## 9. Runtime mode selection

```
scheme := colorMode ≠ "auto" ? colorMode : viewer.appearance.colorScheme
if scheme = "dark" and not supports.dark: scheme := "light"
hc     := viewer.appearance.highContrast
key    := scheme = "dark" ? (hc ? "dark+highContrast" : "dark") : (hc ? "highContrast" : "light")
table  := key = "light" ? tokens : tokens ⊕ modes[key]
```

- **D-9.0 Page lock.** A page may declare its own `colorMode` (WIR `WirPageOptions.colorMode`). While that page is current, it
  replaces the site's `colorMode` in the algorithm above, with the same `supports.dark` fallback and `WV4041` rule. Mounted
  neighbour pages each use their own key, and the backdrop (§10.3) follows the current page's key.
- **D-9.1** The **site lock** (`colorMode`) beats the viewer's scheme preference. The viewer's **highContrast** preference
  always beats the site. Accessibility wins over identity (§14.2).
- **D-9.2** On web, when `forced-colors: active`, renderers MUST NOT fight the user agent
  (`forced-color-adjust: auto`). The runtime still selects the `highContrast` key.
- **D-9.3** An appearance change at runtime re-evaluates token references without remounting. Renderers MAY animate
  color changes over `motion.base`, or instantly under reduced motion.
- **D-9.4** Preview Mode lets Studio force any emitted key. Embed Mode accepts `?theme=light|dark` as the viewer
  scheme input; the site lock still wins.
- **D-9.5** Each site in the feed uses its own key. Tables are never blended across sites.

---

## 10. The site canvas

### 10.1 Geometry

The host gives the site a **stage**: the rectangle available for site content, in logical px (`Sw × Sh`).
Host chrome that is laid out beside the stage, such as a desktop sidebar, is not part of it.

```
W (canvas width)  = Sw                              if Sw < 360
                  = clamp(360px, Sw, 520px)         otherwise
H (canvas height) = Sh
canvas left       = round((Sw − W) / 2)
presentation      = "compact" if W = Sw, else "column"
```

- **D-10.1** On phones (Sw ≤ 520), the canvas fills the stage edge to edge in **compact** presentation.
- **D-10.2** On tablets and desktop (Sw > 520), the canvas is a centred **column** 520 px wide, the full stage height,
  with no corner radius and no vertical inset.
- **D-10.3** 360–520 px is the **design reference range**. Studio previews at 360×780, 390×844, 430×932 and 520×900.
  Below 360 px (for example a folded cover screen) the canvas still fills the stage and never scrolls horizontally, but
  layout fidelity is not guaranteed.
- **D-10.4** The canvas never forces scaling. Browser zoom and pinch-zoom MUST NOT be disabled (no
  `user-scalable=no`, no `maximum-scale`). Paging thresholds are in logical px of the canvas (viewport.md §2).

### 10.2 Safe areas and chrome insets

The host reports `insets = { top, right, bottom, left }` for the canvas. Each value is the OS safe area that intersects the
canvas, plus any host chrome that *overlays* the canvas (for example the Feed Mode site bar, viewport.md §6.1).

- **D-10.5** Backgrounds (`Section` background color, image or video) extend under the insets to the canvas edges.
- **D-10.6** Content padding adds the insets: `left` and `right` apply to every `Section`. `top` applies to the first
  `Section` of a page and to every `Section(fill: viewport)`. `bottom` applies to the last `Section` of a page and to
  every `Section(fill: viewport)`.
- **D-10.7** In column presentation, insets are 0 unless an OS inset intersects the column.

### 10.3 Ambient backdrop (column presentation)

The area of the stage outside the column shows a backdrop derived from the site's active `color.surface` (S):

```
B = mix(S, #000000, 0.30)   if relativeLuminance(S) ≥ 0.18
    mix(S, #FFFFFF, 0.06)   otherwise
B.alpha = 1
backdrop = radial-gradient(ellipse at the column centre, B 0%, B 55%, mix(B, #000000, 0.25) 100%)
```

Test vectors: `#FFFFFF` → `#B3B3B3`, `#FFF8F2` (Sunset) → `#B3AEA9`, `#121214` (base dark) → `#202022`.

- **D-10.8** The host MAY add an **ambient image**. If the current page's first `Section` has an image background, that
  image is drawn with cover fit, Gaussian blur σ = 48 px and 35 % opacity over B, and cross-faded on page change over
  `motion.base`. The ambient image MUST be omitted under `reducedTransparency`, `dataSaver` or `forcedColors`, and its
  cross-fade is instant under reduced motion.
- **D-10.9** Service chrome drawn on the backdrop (such as the desktop action column to the right of the canvas) uses the service UI
  design system. It uses its dark appearance (light foreground) when relativeLuminance(B) < 0.18 and its light
  appearance otherwise.

### 10.4 Container-relative sizing

- **D-10.10** `vw` and `vh` in Webster View mean 1 % of the **canvas** width W and height H, never the browser window.
  Web renderers implement them with container query units on the canvas (`cqw`/`cqh` on a
  `container-type: size` canvas root), not CSS `vw`/`vh`. Native renderers compute them from the canvas layout.
- **D-10.11** `Section(fill: viewport)` has `min-height: 100vh` (= H). It may grow taller than H with its content.
- **D-10.12** User designs define no breakpoints. The canvas width class is fixed (360–520). Layout components adapt
  through container-relative sizes. For example `Grid(columns: auto, minItem: 160px, gap: g)` uses
  `columns = max(1, floor((contentWidth + g) / (minItem + g)))`, and `Section` uses `space.gutter`/`space.section`
  defaults. The exact component props are owned by `packages/components`.
- **D-10.13** Orientation or stage changes re-run §10.1. The viewport keeps the current scroll anchor in view
  (viewport.md §9).

---

## 11. Units outside tokens

| Unit | Meaning | Allowed where |
|---|---|---|
| `px` | logical pixel | everywhere |
| `%` | percentage of the containing box as defined per prop | sizes, positions |
| `vw` / `vh` | 1 % of canvas width / height (§10.4) | sizes, paddings |
| `svh` | synonym of `vh`. The canvas height is already stable: it never changes with browser toolbars or the software keyboard (viewport.md V-7.6) | sizes, paddings |
| `fr` | grid fraction | Grid track lists only |
| `em` | multiple of the element's effective font size | letter spacing only |

Unitless `0` is allowed for any length. Any other unit is a compile error, owned by the language spec. The runtime emits
them as `LengthValue` (host.ts).

---

## 12. Motion and reduced motion

- **D-12.1** Animated properties in system components are limited to `transform` and `opacity`, plus color
  transitions of D-9.3, so animations stay on the compositor at 60 fps.
- **D-12.2** Durations come from `motion.*` tokens or literals ≤ 2 000 ms for non-looping animations (`WV4060`
  warning above 2 000 ms; above 10 000 ms is `WV4009`).
- **D-12.3** Looping or auto-advancing content (carousel autoplay, looping animation, autoplay video) that runs
  longer than 5 s MUST offer a pause control (WCAG 2.2.2). Components declare this; renderers provide it. Authoring
  autoplay without a pause affordance is `WV4061` (warning).
- **D-12.4 Reduced motion.** When `ViewerAppearance.reducedMotion` is true:
  1. page transitions become a cross-fade of 0–120 ms (viewport.md §8);
  2. every component animation duration becomes 0, except opacity fades, which are capped at 120 ms;
  3. autoplay video and animated images (GIF, APNG, animated WebP, all treated as video) start paused on their
     poster or first frame, with a play control;
  4. scroll-linked and parallax effects are disabled;
  5. carousel auto-advance is disabled;
  6. drag-follow page translation is disabled (viewport.md §8.2).
- **D-12.5** Content MUST NOT flash more than 3 times per second. This is author responsibility, enforced by moderation. Renderers
  MUST NOT generate such flashes.

---

## 13. Assets and images

- **D-13.1** Every image or video asset in a published bundle is an `AssetValue` (host.ts) with `ref = ast_…`, intrinsic
  `width`/`height`, `mime`, and optional `focal`, `placeholder` (BlurHash), `dominant` and `alt`. The media module computes them
  at upload, and Studio lets authors set the focal point and default alt.
- **D-13.2 Ratio.** Layout space is reserved before load from `ratio` (prop, `"w:h"` or a number) or else the intrinsic
  ratio. No layout shift is allowed on image load. A ratio outside 1:4 … 4:1 is `WV4053` (warning).
- **D-13.3 Fit.** `fit: cover` (default) or `contain`. There is no distorting `fill`. With `contain`, letterbox areas are transparent.
- **D-13.4 Focal point.** `focal: (x, y)` with x, y ∈ [0, 1] (`WV4052` error outside the range). The prop overrides
  `asset.focal`; the default is (0.5, 0.5). For `cover` with container `cw × ch` and image `iw × ih`:
  ```
  s  = max(cw / iw, ch / ih)
  ox = clamp(cw/2 − x·iw·s, cw − iw·s, 0)
  oy = clamp(ch/2 − y·ih·s, ch − ih·s, 0)
  ```
  The image is drawn at `(ox, oy)` with size `(iw·s, ih·s)`. Web renderers use `object-position: <ox>px <oy>px`.
  Native renderers position the image inside a clipping view.
- **D-13.5 Resolution.** Renderers request `host.assetUrl(asset, { width, dpr, fit, focal, format: 'auto' })`. The
  requested pixel width is `ceil(renderedWidth · dpr)` rounded **up** to the bucket list
  `[160, 240, 320, 480, 640, 750, 828, 1080, 1280, 1536, 2048]` (capped at 2048 and at the intrinsic width).
  `dpr` is clamped to [1, 3], and to 2 under `dataSaver`.
- **D-13.6 Loading.** Before decode, the box shows `dominant` (or `color.surfaceAlt`), then the BlurHash, then fades the image in over
  `motion.fast` (instantly under reduced motion).
- **D-13.7 Alt text.** `Image` requires `alt`, or `decorative: true`. Missing both is language.md `WV4101` (error; the former
  design code `WV4050` is retired, ADR-0001). Decorative images are
  hidden from assistive technology.
- **D-13.8 Video.** A poster is required (author-supplied or server-derived). Autoplay is allowed only when muted, in
  view, not in reduced motion and not under dataSaver. Sound requires a user gesture. Caption tracks SHOULD be provided.
- **D-13.9** Images over which text is placed SHOULD use the `overlay` scrim (see `WV4024`).

---

## 14. Design identity guarantees

### 14.1 What the site controls

- **D-14.1 Frozen look.** A published build embeds its fully resolved token tables (§8.2). Later releases of
  `base`, `@webster/design` or the apps MUST NOT change the colors, spacing, type or motion of an existing build.
  Only renderer bug fixes and the adaptations of §14.2 may change rendering.
- **D-14.2** Inside the canvas, every visual decision comes from the site's tokens and props. No service token leaks
  in (D-2.1, D-2.4).
- **D-14.3** Feed transitions between two sites cross a hard boundary. The outgoing site renders with its own table and
  the incoming site with its own. The only shared visual is the backdrop (column presentation), which cross-fades.

### 14.2 What the host may adapt (the complete list)

1. the `highContrast` layer and renderer highContrast obligations (§5.1.3);
2. text scaling (§6.2);
3. reduced motion (§12);
4. reduced transparency (no ambient image; `overlay` alpha raised to at least 0.8);
5. forced colors on web (D-9.2);
6. safe-area and chrome insets (§10.2);
7. image resolution and format under data saver (D-13.5).

Nothing else may change how a site looks.

### 14.3 Anti-spoofing

- **D-14.4** UI the host renders for a site always looks like WEBSTER (D-2.3) and is attributed to the site where
  relevant, for example a toast shows the site owner's avatar.
- **D-14.5** The canvas is always visually bounded. In compact presentation the host chrome (status bar region, site bar)
  frames it. In column presentation the backdrop frames it. A site cannot draw outside the canvas.

---

## 15. Diagnostics range WV4001–WV4099 (design)

The language spec owns the diagnostic registry and MUST reserve `WV4000`–`WV4099` for this document.

| Code | Severity | Meaning |
|---|---|---|
| WV4001 | error | Unknown token reference |
| WV4002 | error | Token value type does not fit the use site, or motion kind redefined |
| WV4003 | error | Token alias cycle (message lists the path) |
| WV4004 | error | Alias chain deeper than 16 hops |
| WV4005 | error | Unknown mode name (allowed: light, dark, highContrast) |
| WV4006 | error | Unknown token category (includes `wui`) |
| WV4007 | error | `extends` target unknown, cycle, chain > 8, or duplicate design name |
| WV4008 | error | Invalid value or unit for the category; non-constant value |
| WV4009 | error | Value out of range |
| WV4010 | error | Token defined twice in the same scope |
| WV4011 | error | Mode override for a token without a base value |
| WV4020 | warning | Text contrast below 4.5:1 (7:1 for content pairs in highContrast) |
| WV4021 | error | Text contrast below 3:1 |
| WV4022 | warning | Non-text contrast (outline/focus) below 3:1 |
| WV4023 | warning / error | Use-site color combination below 4.5:1 / 3:1 |
| WV4024 | warning | Text over an image/video background without scrim |
| WV4030 | warning | Body text below 14px |
| WV4031 | warning | Text below 12px |
| WV4032 | error | Text below 10px |
| WV4033 | warning | Body line-height below 1.3 |
| WV4034 | error | Line-height below 1.0 |
| WV4035 | warning | Font family not in the catalog and not a project asset |
| WV4040 | info | Design is light-only (no `mode dark` while owning colors) |
| WV4041 | warning | `colorMode: dark` but design does not support dark |
| WV4050 | — | *Retired* (missing `alt` is language.md `WV4101`, error). Not reused. |
| WV4052 | error | Focal point outside [0, 1] |
| WV4053 | warning | Image ratio outside 1:4 … 4:1 |
| WV4060 | warning | Non-looping animation longer than 2 000 ms |
| WV4061 | warning | Autoplay / looping content without pause affordance |

---

## 16. Conformance

`packages/design` and `packages/conformance` MUST include at least:

1. a test that `base` resolves to exactly the values of §5 for all four mode keys;
2. alias late-binding (D-4.14), the ownership rule (D-4.10) and the always-inherited highContrast layer (D-4.11),
   each with a fixture;
3. cycle detection: a 2-cycle, a 3-cycle, a self-reference and a depth-17 chain;
4. every diagnostic in §15 with one failing fixture;
5. the Sunset worked example of §7 (exact codes and ratios);
6. canonicalisation (`#F0A`, `0.25s`, `line: 24px` with `size: 16px` becomes `1.5`);
7. the backdrop formula of §10.3 and the focal-point formula of D-13.4 as pure-function unit tests shared by both renderers.
