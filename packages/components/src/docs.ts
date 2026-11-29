/**
 * Renders docs/spec/components.md from the registry. Pure (no I/O) so that a
 * test can assert the checked-in document is up to date.
 */
import { COMMON_PROPS, COMPONENTS } from './registry.js';
import { COMPONENT_CATEGORIES, type ChildrenSpec, type ComponentSpec, type PropSpec } from './types.js';

const CATEGORY_TITLES: Record<string, string> = {
  layout: 'Layout',
  content: 'Content',
  media: 'Media',
  navigation: 'Navigation',
  input: 'Input',
  social: 'Social',
  commerce: 'Commerce',
  feedback: 'Feedback',
};

function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function children(c: ChildrenSpec): string {
  if (typeof c === 'string') return { none: 'none', text: 'text only', any: 'any elements and text' }[c];
  return `only ${c.only.map((x) => `\`${x}\``).join(', ')}`;
}

function propRow(p: PropSpec): string {
  const flags = [p.required ? '**required**' : '', p.bindable ? 'bindable' : '', p.token ? `\`$${p.token}.*\`` : '', p.range ? `range ${p.range[0]}..${p.range[1]}` : '']
    .filter(Boolean)
    .join(', ');
  return `| \`${p.name}\` | \`${cell(p.type)}\` | ${p.default !== undefined ? `\`${cell(p.default)}\`` : '—'} | ${flags || '—'} | ${cell(p.description)} |`;
}

function component(c: ComponentSpec): string {
  const out: string[] = [];
  out.push(`### ${c.name}`, '', c.summary, '');
  out.push(`- **Category:** ${c.category} · **Since:** ${c.since}`);
  out.push(`- **Children:** ${children(c.children)}`);
  if (c.defaultAction) out.push(`- **Default action:** ${c.defaultAction} (replaced when the author supplies a handler for the primary event).`);
  const a11y = [
    c.a11y.role ? `role \`${c.a11y.role}\`` : '',
    c.a11y.requiredProps?.length ? `requires ${c.a11y.requiredProps.map((p) => `\`${p}\``).join(', ')}${c.a11y.unless ? ` unless \`${c.a11y.unless.prop}: ${String(c.a11y.unless.equals)}\`` : ''} (${c.a11y.code ?? 'WV4102'})` : '',
    c.a11y.labelFrom ? `name from ${c.a11y.labelFrom}` : '',
  ].filter(Boolean);
  out.push(`- **Accessibility:** ${[...a11y, c.a11y.notes].join('; ')}`);
  out.push('');
  if (c.props.length) {
    out.push('| Prop | Type | Default | Flags | Description |', '|---|---|---|---|---|');
    for (const p of c.props) out.push(propRow(p));
    out.push('');
  } else {
    out.push('_No props._', '');
  }
  if (c.events.length) {
    out.push('| Event | `$event` | Description |', '|---|---|---|');
    for (const e of c.events) out.push(`| \`${e.name}\` | ${e.payload ? `\`${cell(e.payload)}\`` : '—'} | ${cell(e.description)} |`);
    out.push('');
  }
  if (c.slots?.length) {
    out.push('| Slot | Accepts | Description |', '|---|---|---|');
    for (const s of c.slots) out.push(`| \`${s.name}\` | ${children(s.children)} | ${cell(s.description)} |`);
    out.push('');
  }
  out.push(`Platforms — Web: ${c.platforms.web} iOS: ${c.platforms.ios} Android: ${c.platforms.android}`, '');
  return out.join('\n');
}

export function renderComponentsMarkdown(): string {
  const out: string[] = [];
  out.push(
    '<!-- GENERATED FILE. Do not edit by hand: run `pnpm --filter @webster/components gen-docs`. Source: packages/components/src/registry.ts -->',
    '',
    '# Webster Official System Components 1.0',
    '',
    'Status: **normative** for Webster View language 1.0. Source of truth: `packages/components/src/registry.ts`.',
    '',
    '## 1. Conformance',
    '',
    '1. `renderer-web` and `renderer-native` MUST implement every component listed here, with every prop, event, slot and accessibility rule. A component MUST NOT be rendered by mapping to raw HTML supplied by the site.',
    '2. The compiler MUST reject element names that are not listed here and are not user components in scope (WV3003), unknown props (WV3006), missing required props (WV3007), invalid enum values (WV3008), type mismatches (WV3005), unknown events (WV3011), disallowed children (WV3026) and unknown slots (WV3025). `checkProps`, `checkEvents` and `checkChildren` from `@webster/components` implement these checks.',
    '3. Prop types use Webster View type syntax (language.md §8). A prop whose type contains string-literal members accepts a bare identifier naming a member (`align: center`) or the equivalent string literal (`align: "center"`).',
    '4. `default` is given as Webster View source text. An omitted optional prop without default is `none`.',
    '5. Props marked *bindable* accept `bind <state>`; the bound state type MUST equal the prop type (WV3033). The runtime updates the state before dispatching the corresponding `change` event.',
    '6. A component with a **default action** performs it on its primary event when no handler for that event is given. Supplying `on <event>:` replaces the default action entirely (the handler may `invoke` the same platform action explicitly).',
    '7. `$event` inside a handler has the type listed in the event table; events without a payload type bind `$event` to `none`.',
    '8. Accessibility requirements listed per component are compile errors with the given code unless stated otherwise. Renderers MUST expose the listed role and accessible name and MUST honour the viewer\'s reduced-motion, text-size and contrast settings.',
    '9. All media props (`image`, `video`, `audio`, `asset` types) accept only uploaded assets; external media URLs are rejected (WV4304).',
    '10. New components and props MAY be added in later minor versions; existing ones MUST NOT change meaning within major version 1.',
    '',
    '## 2. Common props',
    '',
    'The following props have identical names, types, defaults and semantics on every component that lists them (enforced by a registry test). Containers (Section, Box, Stack, Row, Grid, Layer, Scroll, Card) all take the box-model props; flow containers also take `gap`, `align`, `justify`.',
    '',
    '| Prop | Type | Default | Flags | Description |',
    '|---|---|---|---|---|',
  );
  for (const p of Object.values(COMMON_PROPS)) out.push(propRow(p));
  out.push(
    '',
    'Lengths accept `px`, `%`, `vw`, `vh`, `svh` (canvas-relative, see design.md) and `$space/$size/$radius` tokens. `fill` sizes take the remaining space of the parent main axis. Flow direction is vertical for Section, Stack, Card, Box(direction: column) and horizontal for Row, Box(direction: row).',
    '',
    '## 3. Index',
    '',
    '| Component | Category | Summary |',
    '|---|---|---|',
  );
  for (const c of COMPONENTS) out.push(`| [\`${c.name}\`](#${c.name.toLowerCase()}) | ${c.category} | ${cell(c.summary)} |`);
  out.push('', `Total: ${COMPONENTS.length} components.`, '');
  let n = 4;
  for (const cat of COMPONENT_CATEGORIES) {
    const list = COMPONENTS.filter((c) => c.category === cat);
    if (!list.length) continue;
    out.push(`## ${n++}. ${CATEGORY_TITLES[cat]}`, '');
    for (const c of list) out.push(component(c));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
