<!-- GENERATED FILE. Do not edit by hand: run `pnpm --filter @webster/components gen-docs`. Source: packages/components/src/registry.ts -->

# Webster Official System Components 1.0

Status: **normative** for Webster View language 1.0. Source of truth: `packages/components/src/registry.ts`.

## 1. Conformance

1. `renderer-web` and `renderer-native` MUST implement every component listed here, with every prop, event, slot and accessibility rule. A component MUST NOT be rendered by mapping to raw HTML supplied by the site.
2. The compiler MUST reject element names that are not listed here and are not user components in scope (WV3003), unknown props (WV3006), missing required props (WV3007), invalid enum values (WV3008), type mismatches (WV3005), unknown events (WV3011), disallowed children (WV3026) and unknown slots (WV3025). `checkProps`, `checkEvents` and `checkChildren` from `@webster/components` implement these checks.
3. Prop types use Webster View type syntax (language.md §8). A prop whose type contains string-literal members accepts a bare identifier naming a member (`align: center`) or the equivalent string literal (`align: "center"`).
4. `default` is given as Webster View source text. An omitted optional prop without default is `none`.
5. Props marked *bindable* accept `bind <state>`; the bound state type MUST equal the prop type (WV3033). The runtime updates the state before dispatching the corresponding `change` event.
6. A component with a **default action** performs it on its primary event when no handler for that event is given. Supplying `on <event>:` replaces the default action entirely (the handler may `invoke` the same platform action explicitly).
7. `$event` inside a handler has the type listed in the event table; events without a payload type bind `$event` to `none`.
8. Accessibility requirements listed per component are compile errors with the given code unless stated otherwise. Renderers MUST expose the listed role and accessible name and MUST honour the viewer's reduced-motion, text-size and contrast settings.
9. All media props (`image`, `video`, `audio`, `asset` types) accept only uploaded assets; external media URLs are rejected (WV4304).
10. New components and props MAY be added in later minor versions; existing ones MUST NOT change meaning within major version 1.

## 2. Common props

The following props have identical names, types, defaults and semantics on every component that lists them (enforced by a registry test). Containers (Section, Box, Stack, Row, Grid, Layer, Scroll, Card) all take the box-model props; flow containers also take `gap`, `align`, `justify`.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |
| `wrap` | `bool` | `false` | — | Wrap children onto multiple lines. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `textAlign` | `"start" \| "center" \| "end"` | `start` | — | Horizontal text alignment. |
| `textStyle` | `textstyle?` | — | `$type.*` | Typography override from a `$type.*` token. |
| `maxLines` | `int?` | — | range 1..100 | Truncate with an ellipsis after this many lines. |
| `tone` | `"neutral" \| "info" \| "success" \| "warning" \| "danger" \| "accent"` | `neutral` | — | Semantic colour family. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `alt` | `string?` | — | — | Text alternative. Required unless `decorative: true` (WV4101). |
| `decorative` | `bool` | `false` | — | Marks the media as decorative: hidden from assistive technology, `alt` not required. |
| `fit` | `"cover" \| "contain"` | `cover` | — | How media fills its box. |
| `ratio` | `float?` | — | range 0.1..10 | Aspect ratio width/height (e.g. 1.5); defaults to the intrinsic ratio. |
| `name` | `string?` | — | — | Field name used in the enclosing Form submit payload ([a-zA-Z][a-zA-Z0-9_-]{0,63}). |
| `required` | `bool` | `false` | — | Marks the field as required; Form submit is blocked until filled. |
| `helper` | `string?` | — | — | Helper text shown below the field. |
| `error` | `string?` | — | — | Error text; when set the field is marked invalid. |
| `size` | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "xxl"` | `md` | — | Size step. |
| `currency` | `string` | `"KRW"` | — | ISO 4217 currency code. |
| `productId` | `string` | — | **required** | Product id (`prd_…`). |
| `serviceId` | `string` | — | **required** | Service id (`svc_…`). |
| `target` | `"site" \| "page"` | `site` | — | Engagement target inside the current site. |

Lengths accept `px`, `%`, `vw`, `vh`, `svh` (canvas-relative, see design.md) and `$space/$size/$radius` tokens. `fill` sizes take the remaining space of the parent main axis. Flow direction is vertical for Section, Stack, Card, Box(direction: column) and horizontal for Row, Box(direction: row).

## 3. Index

| Component | Category | Summary |
|---|---|---|
| [`Section`](#section) | layout | Top-level vertical block of a page. `fill: viewport` makes it exactly one canvas tall (the "hero" of a page). |
| [`Box`](#box) | layout | Generic container with box-model props; flows its children in `direction`. |
| [`Stack`](#stack) | layout | Vertical flow of children with uniform `gap`. |
| [`Row`](#row) | layout | Horizontal flow of children with uniform `gap`; optional wrapping. |
| [`Grid`](#grid) | layout | Equal-width column grid. Columns collapse to fit `minColumnWidth` on narrow canvases. |
| [`Layer`](#layer) | layout | Stacks children on top of each other (z-axis); each child is placed by `align`/`justify`. |
| [`Spacer`](#spacer) | layout | Empty space: fixed `size`, or flexible (takes remaining main-axis space) when `size` is omitted. |
| [`Divider`](#divider) | layout | Thin separator line. |
| [`Scroll`](#scroll) | layout | Horizontally scrolling strip (carousels). Vertical nested scrolling is discouraged (WV4203). |
| [`Card`](#card) | layout | Surface container with optional media slot; tappable when a `tap` handler is set. |
| [`Text`](#text) | content | Paragraph or inline run of text. |
| [`Heading`](#heading) | content | Section heading, levels 1–6. |
| [`RichText`](#richtext) | content | Safe Markdown subset: paragraphs, **bold**, *italic*, `code`, [links](https://…), - lists, 1. lists, > quotes, ## / ### headings. No HTML, images or tables. |
| [`Quote`](#quote) | content | Block quotation with optional attribution. |
| [`Stat`](#stat) | content | Large number with a label and an optional delta ("1.2만 팔로워"). |
| [`List`](#list) | content | Ordered or unordered list of ListItem. |
| [`ListItem`](#listitem) | content | Item of a List; optional leading icon and trailing text. |
| [`Timeline`](#timeline) | content | Vertical sequence of dated events (career, milestones). |
| [`TimelineItem`](#timelineitem) | content | Entry of a Timeline. |
| [`Badge`](#badge) | content | Small status label. |
| [`Tag`](#tag) | content | Keyword chip; selectable when bound. |
| [`Icon`](#icon) | content | Icon from the built-in Webster icon set (Lucide-compatible names, kebab-case, e.g. "heart", "map-pin"). |
| [`Image`](#image) | media | Responsive image from an uploaded asset. |
| [`Video`](#video) | media | Video player for an uploaded asset; pauses automatically when its page leaves the canvas. |
| [`Audio`](#audio) | media | Compact audio player for an uploaded asset. |
| [`Gallery`](#gallery) | media | Carousel or grid of images/videos with a full-screen viewer. |
| [`Avatar`](#avatar) | media | Circular profile picture with initials fallback. |
| [`QRCode`](#qrcode) | media | QR code rendered locally from a string (no network). |
| [`Link`](#link) | navigation | Inline or block link to a URL (`href`) or to a page of this site (`page`). |
| [`Button`](#button) | navigation | Labelled action button. |
| [`IconButton`](#iconbutton) | navigation | Icon-only button; `label` is mandatory. |
| [`Tabs`](#tabs) | navigation | Tab bar with one visible Tab panel. |
| [`Tab`](#tab) | navigation | One tab of Tabs: its label plus its panel content. |
| [`Accordion`](#accordion) | navigation | Vertically stacked disclosure items. |
| [`AccordionItem`](#accordionitem) | navigation | Disclosure with a title row and collapsible content. |
| [`Sheet`](#sheet) | navigation | Bottom sheet overlay inside the canvas, opened by binding `open` or by its `trigger` slot. |
| [`PageIndicator`](#pageindicator) | navigation | Shows the position of the current page within the site (dots, bar or "2 / 5"). |
| [`NextHint`](#nexthint) | navigation | Subtle "swipe up for more" hint at the bottom of a page; hidden on the last page in Standalone Mode. |
| [`Form`](#form) | input | Groups input fields; submitting collects named fields into `$event.values`. |
| [`TextField`](#textfield) | input | Single-line text input. Password inputs do not exist by design. |
| [`TextArea`](#textarea) | input | Multi-line text input. |
| [`Toggle`](#toggle) | input | On/off switch. |
| [`Checkbox`](#checkbox) | input | Checkbox with label. |
| [`Select`](#select) | input | Single choice from Option children (native picker on mobile). |
| [`Option`](#option) | input | Choice of a Select. |
| [`Slider`](#slider) | input | Numeric range input. |
| [`FollowButton`](#followbutton) | social | Follow / unfollow the site owner (or `user`); state comes from the host. |
| [`ShareButton`](#sharebutton) | social | Opens the share sheet for the site, page, story or a URL. |
| [`ReactionBar`](#reactionbar) | social | Row of reaction buttons with counts from the host. |
| [`GuestbookWidget`](#guestbookwidget) | social | Recent guestbook entries of the owner plus a sign button. |
| [`CommentsWidget`](#commentswidget) | social | Comment count and preview; opens the host comment sheet. |
| [`SocialLinks`](#sociallinks) | social | Row of links to external profiles with recognised service icons. |
| [`ProfileHeader`](#profileheader) | social | Profile hero: cover, avatar, name, handle, bio and stats from author props. |
| [`StoryRing`](#storyring) | social | Avatar with a ring indicating an active story; opens it. |
| [`ProductCard`](#productcard) | commerce | Product tile: image, title, price and optional actions (children). |
| [`PriceTag`](#pricetag) | commerce | Formatted price with optional strike-through original price. |
| [`BuyButton`](#buybutton) | commerce | Adds a product to the viewer's cart for this business. |
| [`ServiceItem`](#serviceitem) | commerce | Bookable service row: title, duration, price, description. |
| [`BookingButton`](#bookingbutton) | commerce | Requests a booking; the host shows slot picker and confirmation. |
| [`Countdown`](#countdown) | feedback | Live countdown to a timestamp; ticks every second while visible. |
| [`Progress`](#progress) | feedback | Determinate progress bar or ring. |
| [`Skeleton`](#skeleton) | feedback | Placeholder shimmer for loading content. |
| [`EmptyState`](#emptystate) | feedback | Friendly placeholder for empty lists. |

Total: 63 components.

## 4. Layout

### Section

Top-level vertical block of a page. `fill: viewport` makes it exactly one canvas tall (the "hero" of a page).

- **Category:** layout · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `region`; name from first Heading child; Exposed as a region labelled by its first Heading; otherwise as a group with no name.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `fill` | `"viewport" \| "content"` | `content` | — | `viewport` = min-height of one canvas (100svh of the canvas); with the default `justify`, a sole `Stack`/`Box`/`Row` child without an explicit `height` that places its content along the height (`justify` ≠ `start`; for a row `align: center\|end`) grows to that height (ADR-0841); `content` = height of its content. |
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |

| Event | `$event` | Description |
|---|---|---|
| `appear` | — | The element became at least 50% visible in the canvas (fires once per page visit). |
| `disappear` | — | The element stopped being visible after having appeared. |

Platforms — Web: Rendered as <section>; `viewport` uses the canvas height, not window height. iOS: Canvas-height View inside the page ScrollView. Android: Canvas-height View inside the page ScrollView.

### Box

Generic container with box-model props; flows its children in `direction`.

- **Category:** layout · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `group`; With a `tap` handler the Box becomes a button and MUST contain text or set `label`.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `direction` | `"column" \| "row"` | `column` | — | Main axis. |
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |
| `wrap` | `bool` | `false` | — | Wrap children onto multiple lines. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Stack

Vertical flow of children with uniform `gap`.

- **Category:** layout · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `none`; Purely presentational.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Row

Horizontal flow of children with uniform `gap`; optional wrapping.

- **Category:** layout · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `none`; Purely presentational; reading order follows source order.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |
| `wrap` | `bool` | `false` | — | Wrap children onto multiple lines. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Grid

Equal-width column grid. Columns collapse to fit `minColumnWidth` on narrow canvases.

- **Category:** layout · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `none`; Reading order is row-major source order.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `columns` | `int` | `2` | range 1..6 | Number of columns. |
| `minColumnWidth` | `length?` | — | `$size.*` | If set, the column count is reduced until every column is at least this wide. |
| `rowGap` | `length?` | — | `$space.*` | Vertical gap; defaults to `gap`. |
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |

Platforms — Web: CSS grid. iOS: Flex-wrap rows computed by the renderer. Android: Flex-wrap rows computed by the renderer.

### Layer

Stacks children on top of each other (z-axis); each child is placed by `align`/`justify`.

- **Category:** layout · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `none`; Children are read bottom-most first (source order).

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Spacer

Empty space: fixed `size`, or flexible (takes remaining main-axis space) when `size` is omitted.

- **Category:** layout · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `none`; Hidden from assistive technology.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `size` | `length?` | — | `$space.*` | Fixed size along the parent main axis. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Divider

Thin separator line.

- **Category:** layout · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `none`; Decorative; not announced.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `orientation` | `"horizontal" \| "vertical"` | `horizontal` | — | Line direction. |
| `thickness` | `length` | `1px` | — | Line thickness. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `inset` | `length` | `0px` | `$space.*` | Indent at both ends. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Scroll

Horizontally scrolling strip (carousels). Vertical nested scrolling is discouraged (WV4203).

- **Category:** layout · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `group`; Keyboard: arrow keys scroll; each child remains focusable.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `axis` | `"horizontal" \| "vertical"` | `horizontal` | — | Scroll axis. |
| `snap` | `bool` | `false` | — | Snap to child edges. |
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |

Platforms — Web: overflow-x: auto with scroll-snap. iOS: Horizontal ScrollView; vertical overscroll is passed to the viewport engine. Android: Horizontal ScrollView; vertical overscroll is passed to the viewport engine.

### Card

Surface container with optional media slot; tappable when a `tap` handler is set.

- **Category:** layout · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `group`; name from label; With a `tap` handler the card is a single button whose name is `label` or its text content.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `variant` | `"elevated" \| "outlined" \| "filled"` | `elevated` | — | Surface treatment. |
| `label` | `string?` | — | — | Accessible name when the card is tappable. |
| `padding` | `length` | `0px` | `$space.*` | Inner spacing on all sides. |
| `paddingX` | `length?` | — | `$space.*` | Horizontal inner spacing; overrides `padding` horizontally. |
| `paddingY` | `length?` | — | `$space.*` | Vertical inner spacing; overrides `padding` vertically. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `minHeight` | `length?` | — | `$size.*` | Minimum height (e.g. `100svh`). |
| `maxWidth` | `length?` | — | `$size.*` | Maximum width; content is centred when narrower than the parent. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `backgroundImage` | `image?` | — | — | Background image (cover-fitted, decorative). |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `shadow` | `shadow?` | — | `$shadow.*` | Elevation shadow; only `$shadow.*` tokens produce shadow values. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `stretch` | — | Cross-axis alignment of children. |
| `justify` | `"start" \| "center" \| "end" \| "between" \| "around" \| "evenly"` | `start` | — | Main-axis distribution of children. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |
| `longpress` | — | Long press / context activation (≥ 500 ms). |

| Slot | Accepts | Description |
|---|---|---|
| `media` | only `Image`, `Video`, `Gallery` | Edge-to-edge media shown above the content. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

## 5. Content

### Text

Paragraph or inline run of text.

- **Category:** content · **Since:** 1.0
- **Children:** text only
- **Accessibility:** role `text`; name from children; Read as plain text.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `variant` | `"body" \| "lead" \| "caption" \| "label" \| "small" \| "mono"` | `body` | — | Typographic role mapped to `$type.*` tokens. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `textAlign` | `"start" \| "center" \| "end"` | `start` | — | Horizontal text alignment. |
| `textStyle` | `textstyle?` | — | `$type.*` | Typography override from a `$type.*` token. |
| `maxLines` | `int?` | — | range 1..100 | Truncate with an ellipsis after this many lines. |
| `weight` | `"regular" \| "medium" \| "bold"` | — | — | Weight override. |
| `selectable` | `bool` | `false` | — | Allow text selection / copy. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Heading

Section heading, levels 1–6.

- **Category:** content · **Since:** 1.0
- **Children:** text only
- **Accessibility:** role `heading`; name from children; Exposes the heading level. Skipped levels warn (WV4106); multiple level-1 headings per page warn (WV4107).

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `level` | `int` | `2` | range 1..6 | Heading level; use one level-1 heading per page. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `textAlign` | `"start" \| "center" \| "end"` | `start` | — | Horizontal text alignment. |
| `textStyle` | `textstyle?` | — | `$type.*` | Typography override from a `$type.*` token. |
| `maxLines` | `int?` | — | range 1..100 | Truncate with an ellipsis after this many lines. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### RichText

Safe Markdown subset: paragraphs, **bold**, *italic*, `code`, [links](https://…), - lists, 1. lists, > quotes, ## / ### headings. No HTML, images or tables.

- **Category:** content · **Since:** 1.0
- **Children:** text only
- **Default action:** open the link URL (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `text`; name from children; Headings inside map to levels below the enclosing Heading. Links with schemes other than http/https/mailto/tel/webster are rendered as plain text (WV4306 at compile time for literals).

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `textAlign` | `"start" \| "center" \| "end"` | `start` | — | Horizontal text alignment. |
| `textStyle` | `textstyle?` | — | `$type.*` | Typography override from a `$type.*` token. |
| `linkColor` | `color?` | — | `$color.*` | Link colour. |

| Event | `$event` | Description |
|---|---|---|
| `link` | `{ url: url }` | A link was activated; default action opens it (with the safety interstitial for external URLs). |

Platforms — Web: Rendered to DOM nodes by the renderer's own parser — never via innerHTML. iOS: Parsed to nested Text spans. Android: Parsed to nested Text spans.

### Quote

Block quotation with optional attribution.

- **Category:** content · **Since:** 1.0
- **Children:** text only
- **Accessibility:** role `text`; Announced as a quote; `cite` read after the text.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `cite` | `string?` | — | — | Attribution line. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `textAlign` | `"start" \| "center" \| "end"` | `start` | — | Horizontal text alignment. |
| `textStyle` | `textstyle?` | — | `$type.*` | Typography override from a `$type.*` token. |
| `maxLines` | `int?` | — | range 1..100 | Truncate with an ellipsis after this many lines. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Stat

Large number with a label and an optional delta ("1.2만 팔로워").

- **Category:** content · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `text`; Read as "<value> <label>, <delta>".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `value` | `string` | — | **required** | Main figure (pre-formatted, e.g. with format_number). |
| `label` | `string` | — | **required** | What the figure measures. |
| `delta` | `string?` | — | — | Change indicator such as "+12%". |
| `tone` | `"neutral" \| "info" \| "success" \| "warning" \| "danger" \| "accent"` | `neutral` | — | Semantic colour family. |
| `textAlign` | `"start" \| "center" \| "end"` | `start` | — | Horizontal text alignment. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### List

Ordered or unordered list of ListItem.

- **Category:** content · **Since:** 1.0
- **Children:** only `ListItem`
- **Accessibility:** role `list`; Exposes item count and position.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `ordered` | `bool` | `false` | — | Numbered list. |
| `marker` | `"bullet" \| "number" \| "check" \| "none"` | `bullet` | — | Marker style (ordered lists use number). |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### ListItem

Item of a List; optional leading icon and trailing text.

- **Category:** content · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `listitem`; With a `tap` handler the item is also a button.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `icon` | `string?` | — | — | Leading icon name. |
| `trailing` | `string?` | — | — | Trailing secondary text. |
| `label` | `string?` | — | — | Accessible name when tappable. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Timeline

Vertical sequence of dated events (career, milestones).

- **Category:** content · **Since:** 1.0
- **Children:** only `TimelineItem`
- **Accessibility:** role `list`; Read as a list in source order.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### TimelineItem

Entry of a Timeline.

- **Category:** content · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `listitem`; Read as "<date>, <title>, <content>".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `title` | `string` | — | **required** | Entry title. |
| `date` | `string?` | — | — | Display date or period, e.g. "2023 — 2025". |
| `icon` | `string?` | — | — | Marker icon name. |
| `tone` | `"neutral" \| "info" \| "success" \| "warning" \| "danger" \| "accent"` | `neutral` | — | Semantic colour family. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Badge

Small status label.

- **Category:** content · **Since:** 1.0
- **Children:** text only
- **Accessibility:** role `text`; name from children; Read as text; colour alone MUST NOT carry meaning.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `tone` | `"neutral" \| "info" \| "success" \| "warning" \| "danger" \| "accent"` | `neutral` | — | Semantic colour family. |
| `variant` | `"solid" \| "soft" \| "outline"` | `soft` | — | Visual weight. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Tag

Keyword chip; selectable when bound.

- **Category:** content · **Since:** 1.0
- **Children:** text only
- **Accessibility:** role `button`; name from children; With `bind` it is a toggle button exposing its selected state; otherwise plain text unless tappable.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `selected` | `bool` | `false` | bindable | Selected state. |
| `icon` | `string?` | — | — | Leading icon name. |
| `tone` | `"neutral" \| "info" \| "success" \| "warning" \| "danger" \| "accent"` | `neutral` | — | Semantic colour family. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |
| `change` | `{ value: bool }` | Selection toggled (only when `selected` is bound). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Icon

Icon from the built-in Webster icon set (Lucide-compatible names, kebab-case, e.g. "heart", "map-pin").

- **Category:** content · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `image`; name from label; Decorative (hidden) unless `label` is set.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `name` | `string` | — | **required** | Icon name; unknown names render a neutral placeholder and warn at runtime. |
| `size` | `length` | `24px` | `$size.*` | Icon box size. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `label` | `string?` | — | — | Accessible name; when omitted the icon is decorative. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

## 6. Media

### Image

Responsive image from an uploaded asset.

- **Category:** media · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `image`; requires `alt` unless `decorative: true` (WV4101); name from alt; Image requires `alt` unless `decorative: true`.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `src` | `image` | — | **required** | Image asset (`asset("…")` or an image-typed value). External URLs are not allowed (WV4304). |
| `alt` | `string?` | — | — | Text alternative. Required unless `decorative: true` (WV4101). |
| `decorative` | `bool` | `false` | — | Marks the media as decorative: hidden from assistive technology, `alt` not required. |
| `fit` | `"cover" \| "contain"` | `cover` | — | How media fills its box. |
| `ratio` | `float?` | — | range 0.1..10 | Aspect ratio width/height (e.g. 1.5); defaults to the intrinsic ratio. |
| `focal` | `{ x: float, y: float }?` | — | — | Focal point 0..1 used when cropping with `cover`. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `border` | `length` | `0px` | — | Border width (0px = no border). |
| `borderColor` | `color?` | — | `$color.*` | Border colour; defaults to `$color.muted` when border > 0. |
| `opacity` | `float` | `1.0` | `$opacity.*`, range 0..1 | Opacity 0..1. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: <img> with srcset from PlatformHost.assetUrl; lazy outside the first canvas. iOS: expo-image with host URL; placeholder from asset BlurHash. Android: expo-image with host URL; placeholder from asset BlurHash.

### Video

Video player for an uploaded asset; pauses automatically when its page leaves the canvas.

- **Category:** media · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `none`; requires `alt` unless `decorative: true` (WV4101); name from alt; Requires `alt` (description) unless decorative; autoplaying video MUST be muted; honours reduced-motion by not autoplaying.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `src` | `video` | — | **required** | Video asset. |
| `poster` | `image?` | — | — | Poster frame. |
| `alt` | `string?` | — | — | Text alternative. Required unless `decorative: true` (WV4101). |
| `decorative` | `bool` | `false` | — | Marks the media as decorative: hidden from assistive technology, `alt` not required. |
| `autoplay` | `bool` | `false` | — | Start when visible. Requires `muted: true` (WV4105). |
| `muted` | `bool` | `false` | — | Start muted. |
| `loop` | `bool` | `false` | — | Loop playback. |
| `controls` | `bool` | `true` | — | Show native controls. |
| `captions` | `asset?` | — | — | WebVTT captions asset. |
| `fit` | `"cover" \| "contain"` | `cover` | — | How media fills its box. |
| `ratio` | `float?` | — | range 0.1..10 | Aspect ratio width/height (e.g. 1.5); defaults to the intrinsic ratio. |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |

| Event | `$event` | Description |
|---|---|---|
| `play` | — | Playback started. |
| `pause` | — | Playback paused. |
| `end` | — | Playback reached the end (not fired when looping). |

Platforms — Web: <video playsinline>. iOS: expo-video; autoplay only when muted. Android: expo-video; autoplay only when muted.

### Audio

Compact audio player for an uploaded asset.

- **Category:** media · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `group`; name from title; Play/pause button labelled "<Play|Pause> <title>".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `src` | `audio` | — | **required** | Audio asset. |
| `title` | `string` | — | **required** | Track title (accessible name). |
| `artist` | `string?` | — | — | Secondary line. |
| `autoplay` | `bool` | `false` | — | Never autoplays with sound in Feed Mode; honoured only after a user gesture. |
| `loop` | `bool` | `false` | — | Loop playback. |

| Event | `$event` | Description |
|---|---|---|
| `play` | — | Playback started. |
| `pause` | — | Playback paused. |
| `end` | — | Playback ended. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Gallery

Carousel or grid of images/videos with a full-screen viewer.

- **Category:** media · **Since:** 1.0
- **Children:** only `Image`, `Video`
- **Accessibility:** role `group`; Carousel exposes "item N of M"; each child keeps its own alt.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `layout` | `"carousel" \| "grid"` | `carousel` | — | Presentation. |
| `columns` | `int` | `3` | range 1..6 | Columns for `grid` layout. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |
| `ratio` | `float?` | — | range 0.1..10 | Aspect ratio width/height (e.g. 1.5); defaults to the intrinsic ratio. |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |
| `viewer` | `bool` | `true` | — | Open a full-screen viewer on tap. |

| Event | `$event` | Description |
|---|---|---|
| `change` | `{ index: int }` | Visible item changed (carousel). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Avatar

Circular profile picture with initials fallback.

- **Category:** media · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `image`; requires `alt` unless `decorative: true` (WV4101); name from alt; Requires `alt` (usually the person's name) unless decorative.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `src` | `image?` | — | — | Image asset; initials of `alt` are shown when absent. |
| `alt` | `string?` | — | — | Text alternative. Required unless `decorative: true` (WV4101). |
| `decorative` | `bool` | `false` | — | Marks the media as decorative: hidden from assistive technology, `alt` not required. |
| `size` | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "xxl"` | `md` | — | Size step. |
| `ring` | `bool` | `false` | — | Accent ring (e.g. active story). |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### QRCode

QR code rendered locally from a string (no network).

- **Category:** media · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `image`; requires `label` (WV4102); name from label; Image with `label` as its name.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `value` | `string` | — | **required** | Encoded text (≤ 1024 chars). |
| `size` | `length` | `160px` | `$size.*` | Edge length. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `background` | `color?` | — | `$color.*` | Background colour. |
| `label` | `string` | — | **required** | Accessible description of what the code links to. |

Platforms — Web: SVG generated by the renderer. iOS: react-native-svg generated by the renderer. Android: react-native-svg generated by the renderer.

## 7. Navigation

### Link

Inline or block link to a URL (`href`) or to a page of this site (`page`).

- **Category:** navigation · **Since:** 1.0
- **Children:** text only
- **Default action:** open `href` (open statement semantics) or navigate to `page` (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `link`; name from children; Exactly one of `href` / `page` (or a `tap` handler) MUST be given.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `href` | `url?` | — | — | Destination URL; external URLs show the host safety interstitial. |
| `page` | `string?` | — | — | Page id of this site (alternative to `href`). |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |
| `underline` | `bool` | `true` | — | Underline the text. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Button

Labelled action button.

- **Category:** navigation · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `button`; requires `label` (WV4102); name from label; Minimum 44×44 px target; disabled/loading exposed as states.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `variant` | `"primary" \| "secondary" \| "ghost" \| "danger"` | `primary` | — | Visual emphasis. |
| `size` | `"sm" \| "md" \| "lg"` | `md` | — | Height step (md ≥ 44px touch target). |
| `icon` | `string?` | — | — | Leading icon name. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |
| `loading` | `bool` | `false` | — | Shows a spinner and blocks taps. |
| `full` | `bool` | `false` | — | Stretch to the parent width. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |
| `longpress` | — | Long press / context activation (≥ 500 ms). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### IconButton

Icon-only button; `label` is mandatory.

- **Category:** navigation · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `button`; requires `label` (WV4102); name from label; Icon-only controls MUST have `label`.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `icon` | `string` | — | **required** | Icon name. |
| `label` | `string` | — | **required** | Accessible name (also shown as tooltip on web). |
| `variant` | `"primary" \| "secondary" \| "ghost" \| "danger"` | `ghost` | — | Visual emphasis. |
| `size` | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "xxl"` | `md` | — | Size step. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |
| `longpress` | — | Long press / context activation (≥ 500 ms). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Tabs

Tab bar with one visible Tab panel.

- **Category:** navigation · **Since:** 1.0
- **Children:** only `Tab`
- **Accessibility:** role `tablist`; Arrow keys move between tabs; panels are tabpanels labelled by their tab.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `selected` | `int` | `0` | bindable | Index of the selected tab. |
| `variant` | `"underline" \| "pill"` | `underline` | — | Tab bar style. |

| Event | `$event` | Description |
|---|---|---|
| `change` | `{ index: int }` | Selected tab changed. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Tab

One tab of Tabs: its label plus its panel content.

- **Category:** navigation · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `tab`; requires `label` (WV4102); name from label; Panel content is rendered only for the selected tab.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `icon` | `string?` | — | — | Icon shown before the label. |
| `badge` | `string?` | — | — | Small count or marker. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Accordion

Vertically stacked disclosure items.

- **Category:** navigation · **Since:** 1.0
- **Children:** only `AccordionItem`
- **Accessibility:** role `group`; Each item header is a button with expanded state.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `multiple` | `bool` | `false` | — | Allow several open items. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### AccordionItem

Disclosure with a title row and collapsible content.

- **Category:** navigation · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `button`; name from title; Header exposes expanded/collapsed state.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `title` | `string` | — | **required** | Header text (accessible name). |
| `open` | `bool` | `false` | bindable | Expanded state. |

| Event | `$event` | Description |
|---|---|---|
| `toggle` | `{ open: bool }` | Expanded state changed. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Sheet

Bottom sheet overlay inside the canvas, opened by binding `open` or by its `trigger` slot.

- **Category:** navigation · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `dialog`; requires `title` (WV4102); name from title; Focus is trapped while open and returns to the trigger on close.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `open` | `bool` | `false` | bindable | Visibility. |
| `title` | `string` | — | **required** | Sheet title (dialog name). |
| `detent` | `"auto" \| "half" \| "full"` | `auto` | — | Sheet height detent. |

| Event | `$event` | Description |
|---|---|---|
| `open` | — | The sheet opened. |
| `close` | — | The sheet was dismissed (swipe down, backdrop, Escape, close button). |

| Slot | Accepts | Description |
|---|---|---|
| `trigger` | any elements and text | Element that opens the sheet when tapped. |

Platforms — Web: Rendered inside the canvas root, not document.body. iOS: Modal View inside the canvas; swipe-down closes. Android: Modal View inside the canvas; back button closes.

### PageIndicator

Shows the position of the current page within the site (dots, bar or "2 / 5").

- **Category:** navigation · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `text`; Read as "Page N of M".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `style` | `"dots" \| "bar" \| "count"` | `dots` | — | Indicator style. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### NextHint

Subtle "swipe up for more" hint at the bottom of a page; hidden on the last page in Standalone Mode.

- **Category:** navigation · **Since:** 1.0
- **Children:** none
- **Default action:** navigate next (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `button`; Activating it navigates to the next page; animation respects reduced motion.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string?` | — | — | Hint text; defaults to the localized "다음" / "Next". |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

## 8. Input

### Form

Groups input fields; submitting collects named fields into `$event.values`.

- **Category:** input · **Since:** 1.0
- **Children:** any elements and text
- **Default action:** invoke webster.form.submit(formId: id, fields: $event.values) and toast the result (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `group`; Enter in a single-line field submits; invalid fields are announced.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `id` | `string` | — | **required** | Author-declared form id: a constant string matching [a-zA-Z][a-zA-Z0-9_-]{0,63} (language.md P-5); used as formId for webster.form.submit and listed in the bundle manifest `forms`. |
| `submitLabel` | `string?` | — | — | If set, a submit Button with this label is appended. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |

| Event | `$event` | Description |
|---|---|---|
| `submit` | `{ values: map<string> }` | The user submitted a valid form. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### TextField

Single-line text input. Password inputs do not exist by design.

- **Category:** input · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `textbox`; requires `label` (WV4104); name from label; Label is always rendered (visually hidden only via `$type` choices is not allowed).

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `value` | `string` | `""` | bindable | Current text. |
| `placeholder` | `string?` | — | — | Placeholder text (never a substitute for `label`). |
| `kind` | `"text" \| "email" \| "tel" \| "url" \| "number" \| "search"` | `text` | — | Keyboard / validation hint. |
| `name` | `string?` | — | — | Field name used in the enclosing Form submit payload ([a-zA-Z][a-zA-Z0-9_-]{0,63}). |
| `required` | `bool` | `false` | — | Marks the field as required; Form submit is blocked until filled. |
| `maxLength` | `int?` | — | range 1..5000 | Maximum length in code points. |
| `helper` | `string?` | — | — | Helper text shown below the field. |
| `error` | `string?` | — | — | Error text; when set the field is marked invalid. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `change` | `{ value: string }` | Value changed by the user (after binding update). |
| `submit` | `{ value: string }` | Enter / return pressed. |
| `focus` | — | Field focused. |
| `blur` | — | Field lost focus. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### TextArea

Multi-line text input.

- **Category:** input · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `textbox`; requires `label` (WV4104); name from label; Multi-line textbox.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `value` | `string` | `""` | bindable | Current text. |
| `placeholder` | `string?` | — | — | Placeholder text. |
| `rows` | `int` | `3` | range 1..20 | Visible rows. |
| `name` | `string?` | — | — | Field name used in the enclosing Form submit payload ([a-zA-Z][a-zA-Z0-9_-]{0,63}). |
| `required` | `bool` | `false` | — | Marks the field as required; Form submit is blocked until filled. |
| `maxLength` | `int?` | — | range 1..5000 | Maximum length in code points. |
| `helper` | `string?` | — | — | Helper text shown below the field. |
| `error` | `string?` | — | — | Error text; when set the field is marked invalid. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `change` | `{ value: string }` | Value changed by the user (after binding update). |
| `focus` | — | Field focused. |
| `blur` | — | Field lost focus. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Toggle

On/off switch.

- **Category:** input · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `switch`; requires `label` (WV4104); name from label; Exposes checked state.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `value` | `bool` | `false` | bindable | On state. |
| `name` | `string?` | — | — | Field name used in the enclosing Form submit payload ([a-zA-Z][a-zA-Z0-9_-]{0,63}). |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `change` | `{ value: bool }` | Toggled by the user. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Checkbox

Checkbox with label.

- **Category:** input · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `checkbox`; requires `label` (WV4104); name from label; Exposes checked state.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `value` | `bool` | `false` | bindable | Checked state. |
| `name` | `string?` | — | — | Field name used in the enclosing Form submit payload ([a-zA-Z][a-zA-Z0-9_-]{0,63}). |
| `required` | `bool` | `false` | — | Marks the field as required; Form submit is blocked until filled. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `change` | `{ value: bool }` | Toggled by the user. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Select

Single choice from Option children (native picker on mobile).

- **Category:** input · **Since:** 1.0
- **Children:** only `Option`
- **Accessibility:** role `menu`; requires `label` (WV4104); name from label; Native select / picker semantics.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `value` | `string?` | `none` | bindable | Selected Option value. |
| `placeholder` | `string?` | — | — | Shown when nothing is selected. |
| `name` | `string?` | — | — | Field name used in the enclosing Form submit payload ([a-zA-Z][a-zA-Z0-9_-]{0,63}). |
| `required` | `bool` | `false` | — | Marks the field as required; Form submit is blocked until filled. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `change` | `{ value: string }` | Selection changed. |

Platforms — Web: <select>. iOS: Action-sheet picker. Android: Dropdown picker.

### Option

Choice of a Select.

- **Category:** input · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `menuitem`; name from label; Values MUST be unique within a Select.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `value` | `string` | — | **required** | Value stored when selected. |
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Slider

Numeric range input.

- **Category:** input · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `slider`; requires `label` (WV4104); name from label; Arrow keys change by `step` (or 1% when continuous).

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `value` | `float` | `0.0` | bindable | Current value. |
| `min` | `float` | `0.0` | — | Minimum. |
| `max` | `float` | `1.0` | — | Maximum. |
| `step` | `float?` | — | — | Step; continuous when omitted. |
| `name` | `string?` | — | — | Field name used in the enclosing Form submit payload ([a-zA-Z][a-zA-Z0-9_-]{0,63}). |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `change` | `{ value: float }` | Value committed (on release). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

## 9. Social

### FollowButton

Follow / unfollow the site owner (or `user`); state comes from the host.

- **Category:** social · **Since:** 1.0
- **Children:** none
- **Default action:** invoke webster.follow / webster.unfollow (userId: user) depending on current state (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `button`; Label is "팔로우"/"팔로잉" (localized by the host); exposes pressed state.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `user` | `string?` | — | — | User id (`usr_…`); defaults to the site owner. |
| `variant` | `"primary" \| "secondary"` | `primary` | — | Visual emphasis. |
| `size` | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "xxl"` | `md` | — | Size step. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |
| `change` | `{ following: bool }` | Follow state changed after the host confirmed. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### ShareButton

Opens the share sheet for the site, page, story or a URL.

- **Category:** social · **Since:** 1.0
- **Children:** none
- **Default action:** share <target> (share statement semantics) (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `button`; Accessible name from `label` or the localized default.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `target` | `"site" \| "page" \| "story" \| "url"` | `site` | — | What to share. |
| `url` | `url?` | — | — | URL to share when `target: url`. |
| `label` | `string?` | — | — | Visible label; icon-only when omitted (accessible name "공유" / "Share"). |
| `variant` | `"primary" \| "secondary" \| "ghost"` | `secondary` | — | Visual emphasis. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |
| `shared` | `{ completed: bool }` | The share sheet completed. |

Platforms — Web: Web Share API, fallback host sheet. iOS: Native share sheet. Android: Native share sheet.

### ReactionBar

Row of reaction buttons with counts from the host.

- **Category:** social · **Since:** 1.0
- **Children:** none
- **Default action:** invoke webster.react(kind, target) (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `toolbar`; Each reaction is a toggle button "<kind>, <count>".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `kinds` | `list<string>` | `["like", "love", "wow", "fire", "clap"]` | — | Reaction kinds to offer (subset of like, love, wow, fire, clap). |
| `target` | `"site" \| "page"` | `site` | — | Engagement target inside the current site. |
| `showCounts` | `bool` | `true` | — | Show aggregated counts. |

| Event | `$event` | Description |
|---|---|---|
| `react` | `{ kind: string, active: bool }` | The viewer reacted (after host confirmation). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### GuestbookWidget

Recent guestbook entries of the owner plus a sign button.

- **Category:** social · **Since:** 1.0
- **Children:** none
- **Default action:** tap on the widget invokes webster.guestbook.open; sign invokes webster.guestbook.sign (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `region`; Region named by its title; entries form a list.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `limit` | `int` | `3` | range 0..20 | Entries shown inline. |
| `allowSign` | `bool` | `true` | — | Show the sign composer button. |
| `title` | `string?` | — | — | Heading; defaults to "방명록" / "Guestbook". |

| Event | `$event` | Description |
|---|---|---|
| `signed` | `{ entryId: string }` | The viewer signed the guestbook. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### CommentsWidget

Comment count and preview; opens the host comment sheet.

- **Category:** social · **Since:** 1.0
- **Children:** none
- **Default action:** invoke webster.comment.open(target) (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `button`; Named "댓글 N개" / "N comments".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `target` | `"site" \| "page"` | `site` | — | Engagement target inside the current site. |
| `preview` | `int` | `2` | range 0..10 | Number of comments previewed inline. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### SocialLinks

Row of links to external profiles with recognised service icons.

- **Category:** social · **Since:** 1.0
- **Children:** none
- **Default action:** open the link URL (with the external-link interstitial) (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `list`; Each link named by `label` or its kind.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `links` | `list<{ kind: string, url: url, label: string? }>` | — | **required** | Links; `kind` selects the icon (instagram, youtube, x, tiktok, github, linkedin, mail, web, …). |
| `style` | `"icons" \| "buttons"` | `icons` | — | Presentation. |
| `size` | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "xxl"` | `md` | — | Size step. |
| `gap` | `length` | `0px` | `$space.*` | Space between children. |

| Event | `$event` | Description |
|---|---|---|
| `open` | `{ url: url, kind: string }` | A link is about to open. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### ProfileHeader

Profile hero: cover, avatar, name, handle, bio and stats from author props.

- **Category:** social · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `region`; Name is a level-1 heading unless the page already has one.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `name` | `string` | — | **required** | Display name. |
| `handle` | `string?` | — | — | Handle without "@". |
| `avatar` | `image?` | — | — | Avatar image. |
| `cover` | `image?` | — | — | Cover image (decorative). |
| `bio` | `string?` | — | — | Short bio (plain text). |
| `verified` | `bool` | `false` | — | Shows the host-verified badge only if the host confirms verification. |

| Slot | Accepts | Description |
|---|---|---|
| `actions` | any elements and text | Buttons under the bio (FollowButton, ShareButton …). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### StoryRing

Avatar with a ring indicating an active story; opens it.

- **Category:** social · **Since:** 1.0
- **Children:** none
- **Default action:** invoke webster.story.open(userId: user) (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `button`; requires `alt` (WV4102); name from alt; Named "<alt>의 스토리" / "<alt>'s story".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `user` | `string?` | — | — | User id (`usr_…`); defaults to the site owner. |
| `src` | `image?` | — | — | Avatar image. |
| `alt` | `string` | — | **required** | Person's name. |
| `size` | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "xxl"` | `md` | — | Size step. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

## 10. Commerce

### ProductCard

Product tile: image, title, price and optional actions (children).

- **Category:** commerce · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `group`; name from title; Image alt defaults to `title`; price read with currency.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `productId` | `string` | — | **required** | Product id (`prd_…`). |
| `title` | `string` | — | **required** | Product name. |
| `image` | `image?` | — | — | Product image. |
| `price` | `int` | — | **required**, range 0..1000000000000 | Price in minor units of `currency` (KRW: won, USD: cents). |
| `currency` | `string` | `"KRW"` | — | ISO 4217 currency code. |
| `compareAt` | `int?` | — | — | Original price for a sale display. |
| `badge` | `string?` | — | — | Short badge text ("NEW"). |
| `alt` | `string?` | — | — | Text alternative. Required unless `decorative: true` (WV4101). |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### PriceTag

Formatted price with optional strike-through original price.

- **Category:** commerce · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `text`; Read as "<price>, 정가 <compareAt>".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `amount` | `int` | — | **required**, range 0..1000000000000 | Amount in minor units. |
| `currency` | `string` | `"KRW"` | — | ISO 4217 currency code. |
| `compareAt` | `int?` | — | — | Original amount. |
| `size` | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "xxl"` | `md` | — | Size step. |
| `color` | `color?` | — | `$color.*` | Foreground (text/icon) colour; inherits when omitted. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### BuyButton

Adds a product to the viewer's cart for this business.

- **Category:** commerce · **Since:** 1.0
- **Children:** none
- **Default action:** invoke webster.cart.add(productId, quantity, variantId) (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `button`; name from label; Busy state while the host call is pending.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `productId` | `string` | — | **required** | Product id (`prd_…`). |
| `quantity` | `int` | `1` | range 1..99 | Quantity to add. |
| `variantId` | `string?` | — | — | Variant id. |
| `label` | `string` | `"장바구니 담기"` | — | Button label. |
| `variant` | `"primary" \| "secondary"` | `primary` | — | Visual emphasis. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |
| `added` | `{ quantity: int, itemCount: int }` | Host confirmed the add. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### ServiceItem

Bookable service row: title, duration, price, description.

- **Category:** commerce · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `group`; name from title; Read as "<title>, <duration>, <price>".

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `serviceId` | `string` | — | **required** | Service id (`svc_…`). |
| `title` | `string` | — | **required** | Service name. |
| `duration` | `duration?` | — | — | Service duration (e.g. 60min written as 3600s or 3600000ms). |
| `price` | `int?` | — | — | Price in minor units. |
| `currency` | `string` | `"KRW"` | — | ISO 4217 currency code. |
| `description` | `string?` | — | — | Short description. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### BookingButton

Requests a booking; the host shows slot picker and confirmation.

- **Category:** commerce · **Since:** 1.0
- **Children:** none
- **Default action:** invoke webster.booking.request(serviceId, slot) (replaced when the author supplies a handler for the primary event).
- **Accessibility:** role `button`; name from label; Host confirmation sheet is mandatory.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `serviceId` | `string` | — | **required** | Service id (`svc_…`). |
| `slot` | `string?` | — | — | Preselected RFC 3339 slot. |
| `label` | `string` | `"예약하기"` | — | Button label. |
| `variant` | `"primary" \| "secondary"` | `primary` | — | Visual emphasis. |
| `disabled` | `bool` | `false` | — | Disables interaction and dims the control. |

| Event | `$event` | Description |
|---|---|---|
| `tap` | — | Primary activation (click, tap, Enter/Space). |
| `requested` | `{ status: string }` | Host confirmed the booking request. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

## 11. Feedback

### Countdown

Live countdown to a timestamp; ticks every second while visible.

- **Category:** feedback · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `timer`; Not live-announced every second; announced politely each minute.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `to` | `int \| string` | — | **required** | Target time: epoch ms or ISO 8601 string. |
| `format` | `"dhms" \| "hms" \| "ms" \| "days"` | `dhms` | — | Displayed units. |
| `label` | `string?` | — | — | Accessible prefix, e.g. "오픈까지". |
| `endText` | `string?` | — | — | Shown when finished. |
| `tone` | `"neutral" \| "info" \| "success" \| "warning" \| "danger" \| "accent"` | `neutral` | — | Semantic colour family. |

| Event | `$event` | Description |
|---|---|---|
| `end` | — | The target time was reached (fires once). |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Progress

Determinate progress bar or ring.

- **Category:** feedback · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `progressbar`; requires `label` (WV4102); name from label; Exposes value 0–100.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `value` | `float` | — | **required**, range 0..1 | Progress 0..1. |
| `label` | `string` | — | **required** | Visible label and accessible name. |
| `shape` | `"bar" \| "ring"` | `bar` | — | Shape. |
| `tone` | `"neutral" \| "info" \| "success" \| "warning" \| "danger" \| "accent"` | `neutral` | — | Semantic colour family. |
| `showValue` | `bool` | `false` | — | Show the percentage. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### Skeleton

Placeholder shimmer for loading content.

- **Category:** feedback · **Since:** 1.0
- **Children:** none
- **Accessibility:** role `none`; Hidden; the container SHOULD expose busy state. Shimmer disabled under reduced motion.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `shape` | `"text" \| "rect" \| "circle"` | `text` | — | Shape. |
| `lines` | `int` | `3` | range 1..10 | Lines for `text`. |
| `width` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`). |
| `height` | `length \| "auto" \| "fill"` | `auto` | `$size.*` | `auto` = content size, `fill` = remaining parent height, or a length. |
| `radius` | `length` | `0px` | `$radius.*` | Corner radius. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.

### EmptyState

Friendly placeholder for empty lists.

- **Category:** feedback · **Since:** 1.0
- **Children:** any elements and text
- **Accessibility:** role `status`; Children typically hold a call-to-action Button.

| Prop | Type | Default | Flags | Description |
|---|---|---|---|---|
| `title` | `string` | — | **required** | Headline. |
| `message` | `string?` | — | — | Explanation. |
| `icon` | `string?` | — | — | Icon name. |

Platforms — Web: Full support. iOS: Full support. Android: Full support.
