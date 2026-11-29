/**
 * Registry of all official Webster system components (language 1.0).
 *
 * Every renderer (renderer-web, renderer-native) MUST implement every entry.
 * Prop names shared between components (see COMMON_PROPS) MUST have identical
 * specs everywhere they appear; a test enforces this.
 */
import type { ComponentSpec, EventSpec, PlatformNotes, PropSpec } from './types.js';

// ---------------------------------------------------------------------------
// Prop helpers
// ---------------------------------------------------------------------------

type PropOpts = Partial<Omit<PropSpec, 'name' | 'type' | 'description'>>;

function prop(name: string, type: string, description: string, opts: PropOpts = {}): PropSpec {
  return { name, type, required: false, description, ...opts };
}
function req(name: string, type: string, description: string, opts: PropOpts = {}): PropSpec {
  return { name, type, description, ...opts, required: true };
}
/** String-literal-union prop: written as a bare identifier in source (`align: center`). */
function choice(name: string, values: string[], def: string | undefined, description: string, opts: PropOpts = {}): PropSpec {
  const type = values.map((v) => JSON.stringify(v)).join(' | ');
  const p: PropSpec = { name, type, required: false, description, enum: values, ...opts };
  if (def !== undefined) p.default = def;
  return p;
}

const ALIGN = ['start', 'center', 'end', 'stretch'];
const JUSTIFY = ['start', 'center', 'end', 'between', 'around', 'evenly'];
const TONES = ['neutral', 'info', 'success', 'warning', 'danger', 'accent'];
const SIZES = ['xs', 'sm', 'md', 'lg', 'xl', 'xxl'];
const ENGAGEMENT_TARGET = ['site', 'page'];

/** Canonical specs of props shared across components. */
export const COMMON_PROPS = {
  padding: prop('padding', 'length', 'Inner spacing on all sides.', { default: '0px', token: 'space' }),
  paddingX: prop('paddingX', 'length?', 'Horizontal inner spacing; overrides `padding` horizontally.', { token: 'space' }),
  paddingY: prop('paddingY', 'length?', 'Vertical inner spacing; overrides `padding` vertically.', { token: 'space' }),
  width: prop('width', 'length | "auto" | "fill"', '`auto` = content size, `fill` = parent width, or a length (`%`, `vw`, `px`).', { default: 'auto', enum: ['auto', 'fill'], token: 'size' }),
  height: prop('height', 'length | "auto" | "fill"', '`auto` = content size, `fill` = remaining parent height, or a length.', { default: 'auto', enum: ['auto', 'fill'], token: 'size' }),
  minHeight: prop('minHeight', 'length?', 'Minimum height (e.g. `100svh`).', { token: 'size' }),
  maxWidth: prop('maxWidth', 'length?', 'Maximum width; content is centred when narrower than the parent.', { token: 'size' }),
  background: prop('background', 'color?', 'Background colour.', { token: 'color' }),
  backgroundImage: prop('backgroundImage', 'image?', 'Background image (cover-fitted, decorative).'),
  radius: prop('radius', 'length', 'Corner radius.', { default: '0px', token: 'radius' }),
  shadow: prop('shadow', 'shadow?', 'Elevation shadow; only `$shadow.*` tokens produce shadow values.', { token: 'shadow' }),
  border: prop('border', 'length', 'Border width (0px = no border).', { default: '0px' }),
  borderColor: prop('borderColor', 'color?', 'Border colour; defaults to `$color.muted` when border > 0.', { token: 'color' }),
  opacity: prop('opacity', 'float', 'Opacity 0..1.', { default: '1.0', range: [0, 1], token: 'opacity' }),
  gap: prop('gap', 'length', 'Space between children.', { default: '0px', token: 'space' }),
  align: choice('align', ALIGN, 'stretch', 'Cross-axis alignment of children.'),
  justify: choice('justify', JUSTIFY, 'start', 'Main-axis distribution of children.'),
  wrap: prop('wrap', 'bool', 'Wrap children onto multiple lines.', { default: 'false' }),
  color: prop('color', 'color?', 'Foreground (text/icon) colour; inherits when omitted.', { token: 'color' }),
  textAlign: choice('textAlign', ['start', 'center', 'end'], 'start', 'Horizontal text alignment.'),
  textStyle: prop('textStyle', 'textstyle?', 'Typography override from a `$type.*` token.', { token: 'type' }),
  maxLines: prop('maxLines', 'int?', 'Truncate with an ellipsis after this many lines.', { range: [1, 100] }),
  tone: choice('tone', TONES, 'neutral', 'Semantic colour family.'),
  disabled: prop('disabled', 'bool', 'Disables interaction and dims the control.', { default: 'false' }),
  label: req('label', 'string', 'Visible label and accessible name.'),
  alt: prop('alt', 'string?', 'Text alternative. Required unless `decorative: true` (WV4101).'),
  decorative: prop('decorative', 'bool', 'Marks the media as decorative: hidden from assistive technology, `alt` not required.', { default: 'false' }),
  fit: choice('fit', ['cover', 'contain'], 'cover', 'How media fills its box.'),
  ratio: prop('ratio', 'float?', 'Aspect ratio width/height (e.g. 1.5); defaults to the intrinsic ratio.', { range: [0.1, 10] }),
  name: prop('name', 'string?', 'Field name used in the enclosing Form submit payload ([a-zA-Z][a-zA-Z0-9_-]{0,63}).'),
  required: prop('required', 'bool', 'Marks the field as required; Form submit is blocked until filled.', { default: 'false' }),
  helper: prop('helper', 'string?', 'Helper text shown below the field.'),
  error: prop('error', 'string?', 'Error text; when set the field is marked invalid.'),
  size: choice('size', SIZES, 'md', 'Size step.'),
  currency: prop('currency', 'string', 'ISO 4217 currency code.', { default: '"KRW"' }),
  productId: req('productId', 'string', 'Product id (`prd_…`).'),
  serviceId: req('serviceId', 'string', 'Service id (`svc_…`).'),
  target: choice('target', ENGAGEMENT_TARGET, 'site', 'Engagement target inside the current site.'),
} satisfies Record<string, PropSpec>;

const C = COMMON_PROPS;

/** Box model props shared by every container component. */
const BOX: PropSpec[] = [C.padding, C.paddingX, C.paddingY, C.width, C.height, C.minHeight, C.maxWidth, C.background, C.backgroundImage, C.radius, C.shadow, C.border, C.borderColor, C.opacity];
/** Flow props shared by flow containers. */
const FLOW: PropSpec[] = [C.gap, C.align, C.justify];
const TEXT_STYLE: PropSpec[] = [C.color, C.textAlign, C.textStyle, C.maxLines];

// ---------------------------------------------------------------------------
// Event helpers
// ---------------------------------------------------------------------------

const ev = (name: string, description: string, payload?: string): EventSpec => (payload ? { name, payload, description } : { name, description });
const TAP = ev('tap', 'Primary activation (click, tap, Enter/Space).');
const LONGPRESS = ev('longpress', 'Long press / context activation (≥ 500 ms).');
const APPEAR = ev('appear', 'The element became at least 50% visible in the canvas (fires once per page visit).');
const DISAPPEAR = ev('disappear', 'The element stopped being visible after having appeared.');
const CHANGE_STR = ev('change', 'Value changed by the user (after binding update).', '{ value: string }');

// ---------------------------------------------------------------------------
// Platform notes
// ---------------------------------------------------------------------------

const FULL: PlatformNotes = { web: 'Full support.', ios: 'Full support.', android: 'Full support.' };
const pn = (web: string, ios: string, android: string): PlatformNotes => ({ web, ios, android });

const spec = (s: Omit<ComponentSpec, 'since'>): ComponentSpec => ({ ...s, since: '1.0' });

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

const layout: ComponentSpec[] = [
  spec({
    name: 'Section',
    category: 'layout',
    summary: 'Top-level vertical block of a page. `fill: viewport` makes it exactly one canvas tall (the "hero" of a page).',
    props: [choice('fill', ['viewport', 'content'], 'content', '`viewport` = min-height of one canvas (100svh of the canvas); with the default `justify`, a sole `Stack`/`Box`/`Row` child without an explicit `height` that places its content along the height (`justify` ≠ `start`; for a row `align: center|end`) grows to that height (ADR-0841); `content` = height of its content.'), ...BOX, ...FLOW],
    events: [APPEAR, DISAPPEAR],
    children: 'any',
    a11y: { role: 'region', labelFrom: 'first Heading child', notes: 'Exposed as a region labelled by its first Heading; otherwise as a group with no name.' },
    platforms: pn('Rendered as <section>; `viewport` uses the canvas height, not window height.', 'Canvas-height View inside the page ScrollView.', 'Canvas-height View inside the page ScrollView.'),
  }),
  spec({
    name: 'Box',
    category: 'layout',
    summary: 'Generic container with box-model props; flows its children in `direction`.',
    props: [choice('direction', ['column', 'row'], 'column', 'Main axis.'), ...BOX, ...FLOW, C.wrap],
    events: [TAP],
    children: 'any',
    a11y: { role: 'group', notes: 'With a `tap` handler the Box becomes a button and MUST contain text or set `label`.' },
    platforms: FULL,
  }),
  spec({
    name: 'Stack',
    category: 'layout',
    summary: 'Vertical flow of children with uniform `gap`.',
    props: [...BOX, ...FLOW],
    events: [],
    children: 'any',
    a11y: { role: 'none', notes: 'Purely presentational.' },
    platforms: FULL,
  }),
  spec({
    name: 'Row',
    category: 'layout',
    summary: 'Horizontal flow of children with uniform `gap`; optional wrapping.',
    props: [...BOX, ...FLOW, C.wrap],
    events: [],
    children: 'any',
    a11y: { role: 'none', notes: 'Purely presentational; reading order follows source order.' },
    platforms: FULL,
  }),
  spec({
    name: 'Grid',
    category: 'layout',
    summary: 'Equal-width column grid. Columns collapse to fit `minColumnWidth` on narrow canvases.',
    props: [
      prop('columns', 'int', 'Number of columns.', { default: '2', range: [1, 6] }),
      prop('minColumnWidth', 'length?', 'If set, the column count is reduced until every column is at least this wide.', { token: 'size' }),
      prop('rowGap', 'length?', 'Vertical gap; defaults to `gap`.', { token: 'space' }),
      ...BOX,
      ...FLOW,
    ],
    events: [],
    children: 'any',
    a11y: { role: 'none', notes: 'Reading order is row-major source order.' },
    platforms: pn('CSS grid.', 'Flex-wrap rows computed by the renderer.', 'Flex-wrap rows computed by the renderer.'),
  }),
  spec({
    name: 'Layer',
    category: 'layout',
    summary: 'Stacks children on top of each other (z-axis); each child is placed by `align`/`justify`.',
    props: [...BOX, ...FLOW],
    events: [],
    children: 'any',
    a11y: { role: 'none', notes: 'Children are read bottom-most first (source order).' },
    platforms: FULL,
  }),
  spec({
    name: 'Spacer',
    category: 'layout',
    summary: 'Empty space: fixed `size`, or flexible (takes remaining main-axis space) when `size` is omitted.',
    props: [prop('size', 'length?', 'Fixed size along the parent main axis.', { token: 'space' })],
    events: [],
    children: 'none',
    a11y: { role: 'none', notes: 'Hidden from assistive technology.' },
    platforms: FULL,
  }),
  spec({
    name: 'Divider',
    category: 'layout',
    summary: 'Thin separator line.',
    props: [
      choice('orientation', ['horizontal', 'vertical'], 'horizontal', 'Line direction.'),
      prop('thickness', 'length', 'Line thickness.', { default: '1px' }),
      C.color,
      prop('inset', 'length', 'Indent at both ends.', { default: '0px', token: 'space' }),
    ],
    events: [],
    children: 'none',
    a11y: { role: 'none', notes: 'Decorative; not announced.' },
    platforms: FULL,
  }),
  spec({
    name: 'Scroll',
    category: 'layout',
    summary: 'Horizontally scrolling strip (carousels). Vertical nested scrolling is discouraged (WV4203).',
    props: [choice('axis', ['horizontal', 'vertical'], 'horizontal', 'Scroll axis.'), prop('snap', 'bool', 'Snap to child edges.', { default: 'false' }), ...BOX, ...FLOW],
    events: [],
    children: 'any',
    a11y: { role: 'group', notes: 'Keyboard: arrow keys scroll; each child remains focusable.' },
    platforms: pn('overflow-x: auto with scroll-snap.', 'Horizontal ScrollView; vertical overscroll is passed to the viewport engine.', 'Horizontal ScrollView; vertical overscroll is passed to the viewport engine.'),
  }),
  spec({
    name: 'Card',
    category: 'layout',
    summary: 'Surface container with optional media slot; tappable when a `tap` handler is set.',
    props: [choice('variant', ['elevated', 'outlined', 'filled'], 'elevated', 'Surface treatment.'), prop('label', 'string?', 'Accessible name when the card is tappable.'), ...BOX, ...FLOW],
    events: [TAP, LONGPRESS],
    children: 'any',
    slots: [{ name: 'media', description: 'Edge-to-edge media shown above the content.', children: { only: ['Image', 'Video', 'Gallery'] } }],
    a11y: { role: 'group', labelFrom: 'label', notes: 'With a `tap` handler the card is a single button whose name is `label` or its text content.' },
    platforms: FULL,
  }),
];

const content: ComponentSpec[] = [
  spec({
    name: 'Text',
    category: 'content',
    summary: 'Paragraph or inline run of text.',
    props: [choice('variant', ['body', 'lead', 'caption', 'label', 'small', 'mono'], 'body', 'Typographic role mapped to `$type.*` tokens.'), ...TEXT_STYLE, choice('weight', ['regular', 'medium', 'bold'], undefined, 'Weight override.'), prop('selectable', 'bool', 'Allow text selection / copy.', { default: 'false' })],
    events: [],
    children: 'text',
    a11y: { role: 'text', labelFrom: 'children', notes: 'Read as plain text.' },
    platforms: FULL,
  }),
  spec({
    name: 'Heading',
    category: 'content',
    summary: 'Section heading, levels 1–6.',
    props: [prop('level', 'int', 'Heading level; use one level-1 heading per page.', { default: '2', range: [1, 6] }), ...TEXT_STYLE],
    events: [],
    children: 'text',
    a11y: { role: 'heading', labelFrom: 'children', notes: 'Exposes the heading level. Skipped levels warn (WV4106); multiple level-1 headings per page warn (WV4107).' },
    platforms: FULL,
  }),
  spec({
    name: 'RichText',
    category: 'content',
    summary: 'Safe Markdown subset: paragraphs, **bold**, *italic*, `code`, [links](https://…), - lists, 1. lists, > quotes, ## / ### headings. No HTML, images or tables.',
    props: [...TEXT_STYLE.filter((p) => p.name !== 'maxLines'), prop('linkColor', 'color?', 'Link colour.', { token: 'color' })],
    events: [ev('link', 'A link was activated; default action opens it (with the safety interstitial for external URLs).', '{ url: url }')],
    children: 'text',
    a11y: { role: 'text', labelFrom: 'children', notes: 'Headings inside map to levels below the enclosing Heading. Links with schemes other than http/https/mailto/tel/webster are rendered as plain text (WV4306 at compile time for literals).' },
    platforms: pn('Rendered to DOM nodes by the renderer\'s own parser — never via innerHTML.', 'Parsed to nested Text spans.', 'Parsed to nested Text spans.'),
    defaultAction: 'open the link URL',
  }),
  spec({
    name: 'Quote',
    category: 'content',
    summary: 'Block quotation with optional attribution.',
    props: [prop('cite', 'string?', 'Attribution line.'), ...TEXT_STYLE],
    events: [],
    children: 'text',
    a11y: { role: 'text', notes: 'Announced as a quote; `cite` read after the text.' },
    platforms: FULL,
  }),
  spec({
    name: 'Stat',
    category: 'content',
    summary: 'Large number with a label and an optional delta ("1.2만 팔로워").',
    props: [req('value', 'string', 'Main figure (pre-formatted, e.g. with format_number).'), req('label', 'string', 'What the figure measures.'), prop('delta', 'string?', 'Change indicator such as "+12%".'), C.tone, C.textAlign],
    events: [],
    children: 'none',
    a11y: { role: 'text', notes: 'Read as "<value> <label>, <delta>".' },
    platforms: FULL,
  }),
  spec({
    name: 'List',
    category: 'content',
    summary: 'Ordered or unordered list of ListItem.',
    props: [prop('ordered', 'bool', 'Numbered list.', { default: 'false' }), choice('marker', ['bullet', 'number', 'check', 'none'], 'bullet', 'Marker style (ordered lists use number).'), C.gap],
    events: [],
    children: { only: ['ListItem'] },
    a11y: { role: 'list', notes: 'Exposes item count and position.' },
    platforms: FULL,
  }),
  spec({
    name: 'ListItem',
    category: 'content',
    summary: 'Item of a List; optional leading icon and trailing text.',
    props: [prop('icon', 'string?', 'Leading icon name.'), prop('trailing', 'string?', 'Trailing secondary text.'), prop('label', 'string?', 'Accessible name when tappable.')],
    events: [TAP],
    children: 'any',
    a11y: { role: 'listitem', notes: 'With a `tap` handler the item is also a button.' },
    platforms: FULL,
  }),
  spec({
    name: 'Timeline',
    category: 'content',
    summary: 'Vertical sequence of dated events (career, milestones).',
    props: [C.gap, C.color],
    events: [],
    children: { only: ['TimelineItem'] },
    a11y: { role: 'list', notes: 'Read as a list in source order.' },
    platforms: FULL,
  }),
  spec({
    name: 'TimelineItem',
    category: 'content',
    summary: 'Entry of a Timeline.',
    props: [req('title', 'string', 'Entry title.'), prop('date', 'string?', 'Display date or period, e.g. "2023 — 2025".'), prop('icon', 'string?', 'Marker icon name.'), C.tone],
    events: [],
    children: 'any',
    a11y: { role: 'listitem', notes: 'Read as "<date>, <title>, <content>".' },
    platforms: FULL,
  }),
  spec({
    name: 'Badge',
    category: 'content',
    summary: 'Small status label.',
    props: [C.tone, choice('variant', ['solid', 'soft', 'outline'], 'soft', 'Visual weight.')],
    events: [],
    children: 'text',
    a11y: { role: 'text', labelFrom: 'children', notes: 'Read as text; colour alone MUST NOT carry meaning.' },
    platforms: FULL,
  }),
  spec({
    name: 'Tag',
    category: 'content',
    summary: 'Keyword chip; selectable when bound.',
    props: [prop('selected', 'bool', 'Selected state.', { default: 'false', bindable: true }), prop('icon', 'string?', 'Leading icon name.'), C.tone],
    events: [TAP, ev('change', 'Selection toggled (only when `selected` is bound).', '{ value: bool }')],
    children: 'text',
    a11y: { role: 'button', labelFrom: 'children', notes: 'With `bind` it is a toggle button exposing its selected state; otherwise plain text unless tappable.' },
    platforms: FULL,
  }),
  spec({
    name: 'Icon',
    category: 'content',
    summary: 'Icon from the built-in Webster icon set (Lucide-compatible names, kebab-case, e.g. "heart", "map-pin").',
    props: [req('name', 'string', 'Icon name; unknown names render a neutral placeholder and warn at runtime.'), prop('size', 'length', 'Icon box size.', { default: '24px', token: 'size' }), C.color, prop('label', 'string?', 'Accessible name; when omitted the icon is decorative.')],
    events: [],
    children: 'none',
    a11y: { role: 'image', labelFrom: 'label', notes: 'Decorative (hidden) unless `label` is set.' },
    platforms: FULL,
  }),
];

const media: ComponentSpec[] = [
  spec({
    name: 'Image',
    category: 'media',
    summary: 'Responsive image from an uploaded asset.',
    props: [req('src', 'image', 'Image asset (`asset("…")` or an image-typed value). External URLs are not allowed (WV4304).'), C.alt, C.decorative, C.fit, C.ratio, prop('focal', '{ x: float, y: float }?', 'Focal point 0..1 used when cropping with `cover`.'), C.width, C.height, C.radius, C.border, C.borderColor, C.opacity],
    events: [TAP],
    children: 'none',
    a11y: { role: 'image', requiredProps: ['alt'], unless: { prop: 'decorative', equals: true }, code: 'WV4101', labelFrom: 'alt', notes: 'Image requires `alt` unless `decorative: true`.' },
    platforms: pn('<img> with srcset from PlatformHost.assetUrl; lazy outside the first canvas.', 'expo-image with host URL; placeholder from asset BlurHash.', 'expo-image with host URL; placeholder from asset BlurHash.'),
  }),
  spec({
    name: 'Video',
    category: 'media',
    summary: 'Video player for an uploaded asset; pauses automatically when its page leaves the canvas.',
    props: [
      req('src', 'video', 'Video asset.'),
      prop('poster', 'image?', 'Poster frame.'),
      C.alt,
      C.decorative,
      prop('autoplay', 'bool', 'Start when visible. Requires `muted: true` (WV4105).', { default: 'false' }),
      prop('muted', 'bool', 'Start muted.', { default: 'false' }),
      prop('loop', 'bool', 'Loop playback.', { default: 'false' }),
      prop('controls', 'bool', 'Show native controls.', { default: 'true' }),
      prop('captions', 'asset?', 'WebVTT captions asset.'),
      C.fit,
      C.ratio,
      C.radius,
    ],
    events: [ev('play', 'Playback started.'), ev('pause', 'Playback paused.'), ev('end', 'Playback reached the end (not fired when looping).')],
    children: 'none',
    a11y: { role: 'none', requiredProps: ['alt'], unless: { prop: 'decorative', equals: true }, code: 'WV4101', labelFrom: 'alt', notes: 'Requires `alt` (description) unless decorative; autoplaying video MUST be muted; honours reduced-motion by not autoplaying.' },
    platforms: pn('<video playsinline>.', 'expo-video; autoplay only when muted.', 'expo-video; autoplay only when muted.'),
  }),
  spec({
    name: 'Audio',
    category: 'media',
    summary: 'Compact audio player for an uploaded asset.',
    props: [req('src', 'audio', 'Audio asset.'), req('title', 'string', 'Track title (accessible name).'), prop('artist', 'string?', 'Secondary line.'), prop('autoplay', 'bool', 'Never autoplays with sound in Feed Mode; honoured only after a user gesture.', { default: 'false' }), prop('loop', 'bool', 'Loop playback.', { default: 'false' })],
    events: [ev('play', 'Playback started.'), ev('pause', 'Playback paused.'), ev('end', 'Playback ended.')],
    children: 'none',
    a11y: { role: 'group', labelFrom: 'title', notes: 'Play/pause button labelled "<Play|Pause> <title>".' },
    platforms: FULL,
  }),
  spec({
    name: 'Gallery',
    category: 'media',
    summary: 'Carousel or grid of images/videos with a full-screen viewer.',
    props: [choice('layout', ['carousel', 'grid'], 'carousel', 'Presentation.'), prop('columns', 'int', 'Columns for `grid` layout.', { default: '3', range: [1, 6] }), C.gap, C.ratio, C.radius, prop('viewer', 'bool', 'Open a full-screen viewer on tap.', { default: 'true' })],
    events: [ev('change', 'Visible item changed (carousel).', '{ index: int }')],
    children: { only: ['Image', 'Video'] },
    a11y: { role: 'group', notes: 'Carousel exposes "item N of M"; each child keeps its own alt.' },
    platforms: FULL,
  }),
  spec({
    name: 'Avatar',
    category: 'media',
    summary: 'Circular profile picture with initials fallback.',
    props: [prop('src', 'image?', 'Image asset; initials of `alt` are shown when absent.'), C.alt, C.decorative, C.size, prop('ring', 'bool', 'Accent ring (e.g. active story).', { default: 'false' })],
    events: [TAP],
    children: 'none',
    a11y: { role: 'image', requiredProps: ['alt'], unless: { prop: 'decorative', equals: true }, code: 'WV4101', labelFrom: 'alt', notes: 'Requires `alt` (usually the person\'s name) unless decorative.' },
    platforms: FULL,
  }),
  spec({
    name: 'QRCode',
    category: 'media',
    summary: 'QR code rendered locally from a string (no network).',
    props: [req('value', 'string', 'Encoded text (≤ 1024 chars).'), prop('size', 'length', 'Edge length.', { default: '160px', token: 'size' }), C.color, C.background, req('label', 'string', 'Accessible description of what the code links to.')],
    events: [],
    children: 'none',
    a11y: { role: 'image', requiredProps: ['label'], code: 'WV4102', labelFrom: 'label', notes: 'Image with `label` as its name.' },
    platforms: pn('SVG generated by the renderer.', 'react-native-svg generated by the renderer.', 'react-native-svg generated by the renderer.'),
  }),
];

const navigation: ComponentSpec[] = [
  spec({
    name: 'Link',
    category: 'navigation',
    summary: 'Inline or block link to a URL (`href`) or to a page of this site (`page`).',
    props: [prop('href', 'url?', 'Destination URL; external URLs show the host safety interstitial.'), prop('page', 'string?', 'Page id of this site (alternative to `href`).'), C.color, prop('underline', 'bool', 'Underline the text.', { default: 'true' })],
    events: [TAP],
    children: 'text',
    a11y: { role: 'link', labelFrom: 'children', notes: 'Exactly one of `href` / `page` (or a `tap` handler) MUST be given.' },
    platforms: FULL,
    defaultAction: 'open `href` (open statement semantics) or navigate to `page`',
  }),
  spec({
    name: 'Button',
    category: 'navigation',
    summary: 'Labelled action button.',
    props: [
      C.label,
      choice('variant', ['primary', 'secondary', 'ghost', 'danger'], 'primary', 'Visual emphasis.'),
      choice('size', ['sm', 'md', 'lg'], 'md', 'Height step (md ≥ 44px touch target).'),
      prop('icon', 'string?', 'Leading icon name.'),
      C.disabled,
      prop('loading', 'bool', 'Shows a spinner and blocks taps.', { default: 'false' }),
      prop('full', 'bool', 'Stretch to the parent width.', { default: 'false' }),
    ],
    events: [TAP, LONGPRESS],
    children: 'none',
    a11y: { role: 'button', requiredProps: ['label'], code: 'WV4102', labelFrom: 'label', notes: 'Minimum 44×44 px target; disabled/loading exposed as states.' },
    platforms: FULL,
  }),
  spec({
    name: 'IconButton',
    category: 'navigation',
    summary: 'Icon-only button; `label` is mandatory.',
    props: [req('icon', 'string', 'Icon name.'), req('label', 'string', 'Accessible name (also shown as tooltip on web).'), choice('variant', ['primary', 'secondary', 'ghost', 'danger'], 'ghost', 'Visual emphasis.'), C.size, C.disabled],
    events: [TAP, LONGPRESS],
    children: 'none',
    a11y: { role: 'button', requiredProps: ['label'], code: 'WV4102', labelFrom: 'label', notes: 'Icon-only controls MUST have `label`.' },
    platforms: FULL,
  }),
  spec({
    name: 'Tabs',
    category: 'navigation',
    summary: 'Tab bar with one visible Tab panel.',
    props: [prop('selected', 'int', 'Index of the selected tab.', { default: '0', bindable: true }), choice('variant', ['underline', 'pill'], 'underline', 'Tab bar style.')],
    events: [ev('change', 'Selected tab changed.', '{ index: int }')],
    children: { only: ['Tab'] },
    a11y: { role: 'tablist', notes: 'Arrow keys move between tabs; panels are tabpanels labelled by their tab.' },
    platforms: FULL,
  }),
  spec({
    name: 'Tab',
    category: 'navigation',
    summary: 'One tab of Tabs: its label plus its panel content.',
    props: [C.label, prop('icon', 'string?', 'Icon shown before the label.'), prop('badge', 'string?', 'Small count or marker.')],
    events: [],
    children: 'any',
    a11y: { role: 'tab', requiredProps: ['label'], code: 'WV4102', labelFrom: 'label', notes: 'Panel content is rendered only for the selected tab.' },
    platforms: FULL,
  }),
  spec({
    name: 'Accordion',
    category: 'navigation',
    summary: 'Vertically stacked disclosure items.',
    props: [prop('multiple', 'bool', 'Allow several open items.', { default: 'false' }), C.gap],
    events: [],
    children: { only: ['AccordionItem'] },
    a11y: { role: 'group', notes: 'Each item header is a button with expanded state.' },
    platforms: FULL,
  }),
  spec({
    name: 'AccordionItem',
    category: 'navigation',
    summary: 'Disclosure with a title row and collapsible content.',
    props: [req('title', 'string', 'Header text (accessible name).'), prop('open', 'bool', 'Expanded state.', { default: 'false', bindable: true })],
    events: [ev('toggle', 'Expanded state changed.', '{ open: bool }')],
    children: 'any',
    a11y: { role: 'button', labelFrom: 'title', notes: 'Header exposes expanded/collapsed state.' },
    platforms: FULL,
  }),
  spec({
    name: 'Sheet',
    category: 'navigation',
    summary: 'Bottom sheet overlay inside the canvas, opened by binding `open` or by its `trigger` slot.',
    props: [prop('open', 'bool', 'Visibility.', { default: 'false', bindable: true }), req('title', 'string', 'Sheet title (dialog name).'), choice('detent', ['auto', 'half', 'full'], 'auto', 'Sheet height detent.')],
    events: [ev('open', 'The sheet opened.'), ev('close', 'The sheet was dismissed (swipe down, backdrop, Escape, close button).')],
    children: 'any',
    slots: [{ name: 'trigger', description: 'Element that opens the sheet when tapped.', children: 'any' }],
    a11y: { role: 'dialog', requiredProps: ['title'], code: 'WV4102', labelFrom: 'title', notes: 'Focus is trapped while open and returns to the trigger on close.' },
    platforms: pn('Rendered inside the canvas root, not document.body.', 'Modal View inside the canvas; swipe-down closes.', 'Modal View inside the canvas; back button closes.'),
  }),
  spec({
    name: 'PageIndicator',
    category: 'navigation',
    summary: 'Shows the position of the current page within the site (dots, bar or "2 / 5").',
    props: [choice('style', ['dots', 'bar', 'count'], 'dots', 'Indicator style.'), C.color],
    events: [],
    children: 'none',
    a11y: { role: 'text', notes: 'Read as "Page N of M".' },
    platforms: FULL,
  }),
  spec({
    name: 'NextHint',
    category: 'navigation',
    summary: 'Subtle "swipe up for more" hint at the bottom of a page; hidden on the last page in Standalone Mode.',
    props: [prop('label', 'string?', 'Hint text; defaults to the localized "다음" / "Next".'), C.color],
    events: [TAP],
    children: 'none',
    a11y: { role: 'button', notes: 'Activating it navigates to the next page; animation respects reduced motion.' },
    platforms: FULL,
    defaultAction: 'navigate next',
  }),
];

const input: ComponentSpec[] = [
  spec({
    name: 'Form',
    category: 'input',
    summary: 'Groups input fields; submitting collects named fields into `$event.values`.',
    props: [req('id', 'string', 'Author-declared form id: a constant string matching [a-zA-Z][a-zA-Z0-9_-]{0,63} (language.md P-5); used as formId for webster.form.submit and listed in the bundle manifest `forms`.'), prop('submitLabel', 'string?', 'If set, a submit Button with this label is appended.'), C.gap],
    events: [ev('submit', 'The user submitted a valid form.', '{ values: map<string> }')],
    children: 'any',
    a11y: { role: 'group', notes: 'Enter in a single-line field submits; invalid fields are announced.' },
    platforms: FULL,
    defaultAction: 'invoke webster.form.submit(formId: id, fields: $event.values) and toast the result',
  }),
  spec({
    name: 'TextField',
    category: 'input',
    summary: 'Single-line text input. Password inputs do not exist by design.',
    props: [
      C.label,
      prop('value', 'string', 'Current text.', { default: '""', bindable: true }),
      prop('placeholder', 'string?', 'Placeholder text (never a substitute for `label`).'),
      choice('kind', ['text', 'email', 'tel', 'url', 'number', 'search'], 'text', 'Keyboard / validation hint.'),
      C.name,
      C.required,
      prop('maxLength', 'int?', 'Maximum length in code points.', { range: [1, 5000] }),
      C.helper,
      C.error,
      C.disabled,
    ],
    events: [CHANGE_STR, ev('submit', 'Enter / return pressed.', '{ value: string }'), ev('focus', 'Field focused.'), ev('blur', 'Field lost focus.')],
    children: 'none',
    a11y: { role: 'textbox', requiredProps: ['label'], code: 'WV4104', labelFrom: 'label', notes: 'Label is always rendered (visually hidden only via `$type` choices is not allowed).' },
    platforms: FULL,
  }),
  spec({
    name: 'TextArea',
    category: 'input',
    summary: 'Multi-line text input.',
    props: [
      C.label,
      prop('value', 'string', 'Current text.', { default: '""', bindable: true }),
      prop('placeholder', 'string?', 'Placeholder text.'),
      prop('rows', 'int', 'Visible rows.', { default: '3', range: [1, 20] }),
      C.name,
      C.required,
      prop('maxLength', 'int?', 'Maximum length in code points.', { range: [1, 5000] }),
      C.helper,
      C.error,
      C.disabled,
    ],
    events: [CHANGE_STR, ev('focus', 'Field focused.'), ev('blur', 'Field lost focus.')],
    children: 'none',
    a11y: { role: 'textbox', requiredProps: ['label'], code: 'WV4104', labelFrom: 'label', notes: 'Multi-line textbox.' },
    platforms: FULL,
  }),
  spec({
    name: 'Toggle',
    category: 'input',
    summary: 'On/off switch.',
    props: [C.label, prop('value', 'bool', 'On state.', { default: 'false', bindable: true }), C.name, C.disabled],
    events: [ev('change', 'Toggled by the user.', '{ value: bool }')],
    children: 'none',
    a11y: { role: 'switch', requiredProps: ['label'], code: 'WV4104', labelFrom: 'label', notes: 'Exposes checked state.' },
    platforms: FULL,
  }),
  spec({
    name: 'Checkbox',
    category: 'input',
    summary: 'Checkbox with label.',
    props: [C.label, prop('value', 'bool', 'Checked state.', { default: 'false', bindable: true }), C.name, C.required, C.disabled],
    events: [ev('change', 'Toggled by the user.', '{ value: bool }')],
    children: 'none',
    a11y: { role: 'checkbox', requiredProps: ['label'], code: 'WV4104', labelFrom: 'label', notes: 'Exposes checked state.' },
    platforms: FULL,
  }),
  spec({
    name: 'Select',
    category: 'input',
    summary: 'Single choice from Option children (native picker on mobile).',
    props: [C.label, prop('value', 'string?', 'Selected Option value.', { default: 'none', bindable: true }), prop('placeholder', 'string?', 'Shown when nothing is selected.'), C.name, C.required, C.disabled],
    events: [ev('change', 'Selection changed.', '{ value: string }')],
    children: { only: ['Option'] },
    a11y: { role: 'menu', requiredProps: ['label'], code: 'WV4104', labelFrom: 'label', notes: 'Native select / picker semantics.' },
    platforms: pn('<select>.', 'Action-sheet picker.', 'Dropdown picker.'),
  }),
  spec({
    name: 'Option',
    category: 'input',
    summary: 'Choice of a Select.',
    props: [req('value', 'string', 'Value stored when selected.'), C.label, C.disabled],
    events: [],
    children: 'none',
    a11y: { role: 'menuitem', labelFrom: 'label', notes: 'Values MUST be unique within a Select.' },
    platforms: FULL,
  }),
  spec({
    name: 'Slider',
    category: 'input',
    summary: 'Numeric range input.',
    props: [C.label, prop('value', 'float', 'Current value.', { default: '0.0', bindable: true }), prop('min', 'float', 'Minimum.', { default: '0.0' }), prop('max', 'float', 'Maximum.', { default: '1.0' }), prop('step', 'float?', 'Step; continuous when omitted.'), C.name, C.disabled],
    events: [ev('change', 'Value committed (on release).', '{ value: float }')],
    children: 'none',
    a11y: { role: 'slider', requiredProps: ['label'], code: 'WV4104', labelFrom: 'label', notes: 'Arrow keys change by `step` (or 1% when continuous).' },
    platforms: FULL,
  }),
];

const social: ComponentSpec[] = [
  spec({
    name: 'FollowButton',
    category: 'social',
    summary: 'Follow / unfollow the site owner (or `user`); state comes from the host.',
    props: [prop('user', 'string?', 'User id (`usr_…`); defaults to the site owner.'), choice('variant', ['primary', 'secondary'], 'primary', 'Visual emphasis.'), C.size],
    events: [TAP, ev('change', 'Follow state changed after the host confirmed.', '{ following: bool }')],
    children: 'none',
    a11y: { role: 'button', notes: 'Label is "팔로우"/"팔로잉" (localized by the host); exposes pressed state.' },
    platforms: FULL,
    defaultAction: 'invoke webster.follow / webster.unfollow (userId: user) depending on current state',
  }),
  spec({
    name: 'ShareButton',
    category: 'social',
    summary: 'Opens the share sheet for the site, page, story or a URL.',
    props: [choice('target', ['site', 'page', 'story', 'url'], 'site', 'What to share.'), prop('url', 'url?', 'URL to share when `target: url`.'), prop('label', 'string?', 'Visible label; icon-only when omitted (accessible name "공유" / "Share").'), choice('variant', ['primary', 'secondary', 'ghost'], 'secondary', 'Visual emphasis.')],
    events: [TAP, ev('shared', 'The share sheet completed.', '{ completed: bool }')],
    children: 'none',
    a11y: { role: 'button', notes: 'Accessible name from `label` or the localized default.' },
    platforms: pn('Web Share API, fallback host sheet.', 'Native share sheet.', 'Native share sheet.'),
    defaultAction: 'share <target> (share statement semantics)',
  }),
  spec({
    name: 'ReactionBar',
    category: 'social',
    summary: 'Row of reaction buttons with counts from the host.',
    props: [prop('kinds', 'list<string>', 'Reaction kinds to offer (subset of like, love, wow, fire, clap).', { default: '["like", "love", "wow", "fire", "clap"]' }), C.target, prop('showCounts', 'bool', 'Show aggregated counts.', { default: 'true' })],
    events: [ev('react', 'The viewer reacted (after host confirmation).', '{ kind: string, active: bool }')],
    children: 'none',
    a11y: { role: 'toolbar', notes: 'Each reaction is a toggle button "<kind>, <count>".' },
    platforms: FULL,
    defaultAction: 'invoke webster.react(kind, target)',
  }),
  spec({
    name: 'GuestbookWidget',
    category: 'social',
    summary: 'Recent guestbook entries of the owner plus a sign button.',
    props: [prop('limit', 'int', 'Entries shown inline.', { default: '3', range: [0, 20] }), prop('allowSign', 'bool', 'Show the sign composer button.', { default: 'true' }), prop('title', 'string?', 'Heading; defaults to "방명록" / "Guestbook".')],
    events: [ev('signed', 'The viewer signed the guestbook.', '{ entryId: string }')],
    children: 'none',
    a11y: { role: 'region', notes: 'Region named by its title; entries form a list.' },
    platforms: FULL,
    defaultAction: 'tap on the widget invokes webster.guestbook.open; sign invokes webster.guestbook.sign',
  }),
  spec({
    name: 'CommentsWidget',
    category: 'social',
    summary: 'Comment count and preview; opens the host comment sheet.',
    props: [C.target, prop('preview', 'int', 'Number of comments previewed inline.', { default: '2', range: [0, 10] })],
    events: [TAP],
    children: 'none',
    a11y: { role: 'button', notes: 'Named "댓글 N개" / "N comments".' },
    platforms: FULL,
    defaultAction: 'invoke webster.comment.open(target)',
  }),
  spec({
    name: 'SocialLinks',
    category: 'social',
    summary: 'Row of links to external profiles with recognised service icons.',
    props: [req('links', 'list<{ kind: string, url: url, label: string? }>', 'Links; `kind` selects the icon (instagram, youtube, x, tiktok, github, linkedin, mail, web, …).'), choice('style', ['icons', 'buttons'], 'icons', 'Presentation.'), C.size, C.gap],
    events: [ev('open', 'A link is about to open.', '{ url: url, kind: string }')],
    children: 'none',
    a11y: { role: 'list', notes: 'Each link named by `label` or its kind.' },
    platforms: FULL,
    defaultAction: 'open the link URL (with the external-link interstitial)',
  }),
  spec({
    name: 'ProfileHeader',
    category: 'social',
    summary: 'Profile hero: cover, avatar, name, handle, bio and stats from author props.',
    props: [req('name', 'string', 'Display name.'), prop('handle', 'string?', 'Handle without "@".'), prop('avatar', 'image?', 'Avatar image.'), prop('cover', 'image?', 'Cover image (decorative).'), prop('bio', 'string?', 'Short bio (plain text).'), prop('verified', 'bool', 'Shows the host-verified badge only if the host confirms verification.', { default: 'false' })],
    events: [],
    children: 'none',
    slots: [{ name: 'actions', description: 'Buttons under the bio (FollowButton, ShareButton …).', children: 'any' }],
    a11y: { role: 'region', notes: 'Name is a level-1 heading unless the page already has one.' },
    platforms: FULL,
  }),
  spec({
    name: 'StoryRing',
    category: 'social',
    summary: 'Avatar with a ring indicating an active story; opens it.',
    props: [prop('user', 'string?', 'User id (`usr_…`); defaults to the site owner.'), prop('src', 'image?', 'Avatar image.'), req('alt', 'string', 'Person\'s name.'), C.size],
    events: [TAP],
    children: 'none',
    a11y: { role: 'button', requiredProps: ['alt'], code: 'WV4102', labelFrom: 'alt', notes: 'Named "<alt>의 스토리" / "<alt>\'s story".' },
    platforms: FULL,
    defaultAction: 'invoke webster.story.open(userId: user)',
  }),
];

const commerce: ComponentSpec[] = [
  spec({
    name: 'ProductCard',
    category: 'commerce',
    summary: 'Product tile: image, title, price and optional actions (children).',
    props: [C.productId, req('title', 'string', 'Product name.'), prop('image', 'image?', 'Product image.'), req('price', 'int', 'Price in minor units of `currency` (KRW: won, USD: cents).', { range: [0, 1_000_000_000_000] }), C.currency, prop('compareAt', 'int?', 'Original price for a sale display.'), prop('badge', 'string?', 'Short badge text ("NEW").'), C.alt],
    events: [TAP],
    children: 'any',
    a11y: { role: 'group', labelFrom: 'title', notes: 'Image alt defaults to `title`; price read with currency.' },
    platforms: FULL,
  }),
  spec({
    name: 'PriceTag',
    category: 'commerce',
    summary: 'Formatted price with optional strike-through original price.',
    props: [req('amount', 'int', 'Amount in minor units.', { range: [0, 1_000_000_000_000] }), C.currency, prop('compareAt', 'int?', 'Original amount.'), C.size, C.color],
    events: [],
    children: 'none',
    a11y: { role: 'text', notes: 'Read as "<price>, 정가 <compareAt>".' },
    platforms: FULL,
  }),
  spec({
    name: 'BuyButton',
    category: 'commerce',
    summary: 'Adds a product to the viewer\'s cart for this business.',
    props: [C.productId, prop('quantity', 'int', 'Quantity to add.', { default: '1', range: [1, 99] }), prop('variantId', 'string?', 'Variant id.'), prop('label', 'string', 'Button label.', { default: '"장바구니 담기"' }), choice('variant', ['primary', 'secondary'], 'primary', 'Visual emphasis.'), C.disabled],
    events: [TAP, ev('added', 'Host confirmed the add.', '{ quantity: int, itemCount: int }')],
    children: 'none',
    a11y: { role: 'button', labelFrom: 'label', notes: 'Busy state while the host call is pending.' },
    platforms: FULL,
    defaultAction: 'invoke webster.cart.add(productId, quantity, variantId)',
  }),
  spec({
    name: 'ServiceItem',
    category: 'commerce',
    summary: 'Bookable service row: title, duration, price, description.',
    props: [C.serviceId, req('title', 'string', 'Service name.'), prop('duration', 'duration?', 'Service duration (e.g. 60min written as 3600s or 3600000ms).'), prop('price', 'int?', 'Price in minor units.'), C.currency, prop('description', 'string?', 'Short description.')],
    events: [TAP],
    children: 'any',
    a11y: { role: 'group', labelFrom: 'title', notes: 'Read as "<title>, <duration>, <price>".' },
    platforms: FULL,
  }),
  spec({
    name: 'BookingButton',
    category: 'commerce',
    summary: 'Requests a booking; the host shows slot picker and confirmation.',
    props: [C.serviceId, prop('slot', 'string?', 'Preselected RFC 3339 slot.'), prop('label', 'string', 'Button label.', { default: '"예약하기"' }), choice('variant', ['primary', 'secondary'], 'primary', 'Visual emphasis.'), C.disabled],
    events: [TAP, ev('requested', 'Host confirmed the booking request.', '{ status: string }')],
    children: 'none',
    a11y: { role: 'button', labelFrom: 'label', notes: 'Host confirmation sheet is mandatory.' },
    platforms: FULL,
    defaultAction: 'invoke webster.booking.request(serviceId, slot)',
  }),
];

const feedback: ComponentSpec[] = [
  spec({
    name: 'Countdown',
    category: 'feedback',
    summary: 'Live countdown to a timestamp; ticks every second while visible.',
    props: [req('to', 'int | string', 'Target time: epoch ms or ISO 8601 string.'), choice('format', ['dhms', 'hms', 'ms', 'days'], 'dhms', 'Displayed units.'), prop('label', 'string?', 'Accessible prefix, e.g. "오픈까지".'), prop('endText', 'string?', 'Shown when finished.'), C.tone],
    events: [ev('end', 'The target time was reached (fires once).')],
    children: 'none',
    a11y: { role: 'timer', notes: 'Not live-announced every second; announced politely each minute.' },
    platforms: FULL,
  }),
  spec({
    name: 'Progress',
    category: 'feedback',
    summary: 'Determinate progress bar or ring.',
    props: [req('value', 'float', 'Progress 0..1.', { range: [0, 1] }), C.label, choice('shape', ['bar', 'ring'], 'bar', 'Shape.'), C.tone, prop('showValue', 'bool', 'Show the percentage.', { default: 'false' })],
    events: [],
    children: 'none',
    a11y: { role: 'progressbar', requiredProps: ['label'], code: 'WV4102', labelFrom: 'label', notes: 'Exposes value 0–100.' },
    platforms: FULL,
  }),
  spec({
    name: 'Skeleton',
    category: 'feedback',
    summary: 'Placeholder shimmer for loading content.',
    props: [choice('shape', ['text', 'rect', 'circle'], 'text', 'Shape.'), prop('lines', 'int', 'Lines for `text`.', { default: '3', range: [1, 10] }), C.width, C.height, C.radius],
    events: [],
    children: 'none',
    a11y: { role: 'none', notes: 'Hidden; the container SHOULD expose busy state. Shimmer disabled under reduced motion.' },
    platforms: FULL,
  }),
  spec({
    name: 'EmptyState',
    category: 'feedback',
    summary: 'Friendly placeholder for empty lists.',
    props: [req('title', 'string', 'Headline.'), prop('message', 'string?', 'Explanation.'), prop('icon', 'string?', 'Icon name.')],
    events: [],
    children: 'any',
    a11y: { role: 'status', notes: 'Children typically hold a call-to-action Button.' },
    platforms: FULL,
  }),
];

/** All official system components, in documentation order. */
export const COMPONENTS: readonly ComponentSpec[] = Object.freeze([
  ...layout,
  ...content,
  ...media,
  ...navigation,
  ...input,
  ...social,
  ...commerce,
  ...feedback,
]);

const BY_NAME: ReadonlyMap<string, ComponentSpec> = new Map(COMPONENTS.map((c) => [c.name, c]));

/** Look up a system component spec by exact name. */
export function getComponent(name: string): ComponentSpec | undefined {
  return BY_NAME.get(name);
}

/** All component specs, optionally filtered by category. */
export function listComponents(category?: ComponentSpec['category']): ComponentSpec[] {
  return COMPONENTS.filter((c) => category === undefined || c.category === category);
}

/** True when `name` is an official system component (usable as WIR `el` type). */
export function isSystemComponent(name: string): boolean {
  return BY_NAME.has(name);
}

/** Names of all system components. */
export function componentNames(): string[] {
  return COMPONENTS.map((c) => c.name);
}
