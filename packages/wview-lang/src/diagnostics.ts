/**
 * Diagnostic registry (language.md §14.2, design.md §15) and helpers.
 *
 * Every code the compiler can emit is listed here with its default severity, the message template of the spec and
 * a longer explanation (`explainDiagnostic`). Codes are stable within language major 1.
 */
import type { Diagnostic, Severity } from '@webster/wir';
import { LineMap, type Span } from './source.js';

export interface DiagnosticInfo {
  code: string;
  severity: Severity;
  /** Message template from the spec (`{x}` = parameter). */
  template: string;
  /** Longer explanation with the rule reference. */
  explanation: string;
  /** Spec rule(s). */
  rule: string;
}

type Row = [code: string, severity: Severity, template: string, rule: string, explanation: string];

const ROWS: Row[] = [
  ['WV0001', 'error', 'internal compiler error: {detail}', 'ADR-0108', 'The compiler produced output that failed its own validation. This is a compiler bug; please report it with the source.'],
  // Lexical
  ['WV1001', 'error', 'invalid character `{char}`', 'L-6', 'Identifiers are ASCII only. Non-ASCII characters are allowed only inside string literals and comments (homoglyph protection).'],
  ['WV1002', 'error', 'unterminated string literal', 'L-20', 'Strings are single-line. Close the string before the end of the line; use `\\n` for a line break.'],
  ['WV1003', 'error', 'unterminated block comment', '§2.2', 'A `/*` comment must be closed with `*/`. Block comments do not nest.'],
  ['WV1004', 'error', 'invalid escape sequence `\\{c}`', 'L-21', 'Valid escapes are `\\n \\t \\r \\" \\\\ \\{ \\}` and `\\u{X…}`.'],
  ['WV1005', 'error', 'invalid Unicode escape `{text}`', 'L-21', '`\\u{…}` takes 1–6 hex digits naming a Unicode scalar value (no surrogates, at most U+10FFFF).'],
  ['WV1006', 'error', 'malformed number `{text}`', 'L-11, L-16', 'No leading zeros, no leading/trailing dot, `_` only between digits, no hexadecimal; durations must be whole milliseconds.'],
  ['WV1007', 'error', 'invalid color literal `{text}`; expected 3, 4, 6 or 8 hex digits', 'L-18', 'Colors are `#RGB`, `#RGBA`, `#RRGGBB` or `#RRGGBBAA`.'],
  ['WV1008', 'error', 'unknown unit `{unit}`; expected px, %, vw, vh, svh, fr, em, ms, s or deg', 'L-14', 'A number may only be followed directly by one of the unit suffixes.'],
  ['WV1009', 'error', 'malformed token reference `{text}`; expected `$category.name`', 'L-25', 'A `$` must start `$event`, `$result`, `$viewer`, `$site` or a token reference `$category.name` without whitespace.'],
  ['WV1010', 'error', 'unterminated interpolation in string literal', 'L-22', 'An interpolation `{ expr }` must be closed with `}` before the end of the string.'],
  ['WV1011', 'error', 'source is not valid UTF-8 (byte offset {offset})', 'L-1', 'Source files must be well-formed UTF-8 (no overlong forms, surrogates or truncated sequences).'],
  ['WV1012', 'error', 'forbidden whitespace or control character U+{hex}', 'L-3', 'Only SPACE and TAB are whitespace. Other control or special space characters are rejected outside strings and comments.'],
  ['WV1013', 'error', 'bidirectional control character U+{hex} is not allowed', 'L-4', 'Bidi controls are rejected everywhere (Trojan Source). Inside strings write them as `\\u{…}` escapes.'],
  ['WV1014', 'error', 'number `{text}` out of range', 'L-12', 'Integers must be at most 2^53−1; floats must be finite.'],
  // Syntax
  ['WV2001', 'error', 'unexpected `{found}`; expected {expected}', '§3', 'The parser found a token that cannot appear here. Also used for reserved words and doubled separators.'],
  ['WV2002', 'error', 'missing header; files must start with `webster {major}.{minor}`', 'G-1', 'Every file starts with the header `webster 1.0` (only comments and blank lines may precede it).'],
  ['WV2003', 'error', 'malformed header `{text}`', 'G-1, V-1', 'The header version is `MAJOR.MINOR` without leading zeros, e.g. `webster 1.0`.'],
  ['WV2004', 'error', 'unclosed `{open}` opened at {line}:{col}', '§3', 'A bracket or brace was opened but never closed.'],
  ['WV2005', 'error', 'missing separator between {a} and {b}', 'L-30', 'Items of delimited lists (arguments, records, lists, `site {}`, `state {}`) are separated by `,` or a line break.'],
  ['WV2006', 'error', '`{decl}` is not allowed in a `{kind}` file / here', 'G-3', 'Each file kind accepts a fixed set of top-level declarations (language.md §3.2 table).'],
  ['WV2007', 'error', 'duplicate `{block}` block', 'G-3', 'A `.wview` file has exactly one `site` block and at most one site-level `state` block.'],
  ['WV2008', 'error', 'imports must come before declarations', 'G-2', 'Move all `import` lines directly after the header.'],
  ['WV2009', 'error', '`{op}` cannot be chained; add parentheses', '§3.7', 'Equality and relational operators are non-associative: write `(a == b) == c`.'],
  ['WV2010', 'error', '`else` without a preceding `if` block', 'G-18', '`else` must follow the closing `}` of an `if` block.'],
  ['WV2011', 'error', 'invalid child; expected an element, `if`, `for`, `slot`, `fill` or a text expression', '§3.4', 'Element bodies contain elements, `if`/`for` children, slot outlets, `fill` blocks or text expressions.'],
  ['WV2012', 'error', 'invalid assignment target', '§3.6', 'Assignment targets are `name`, `name.field` or `name[index]` paths.'],
  ['WV2013', 'error', 'elements take named arguments only', 'G-8', 'Write `Text(variant: lead)`, not `Text(lead)`.'],
  ['WV2014', 'error', 'do not mix positional and named arguments', 'G-15', 'Call arguments are either all positional or all named.'],
  ['WV2015', 'error', '`bind` is only allowed as a named argument value', 'G-13', '`bind state` is only valid as `prop: bind state` on an element.'],
  ['WV2016', 'error', 'duplicate `{clause}` clause in `for`', 'G-11', 'A `for` header has at most one `key` and one `index` clause, `key` first.'],
  ['WV2017', 'error', 'expected a statement or `{ … }` block after `on {event}:`', '§3.5', 'A handler is one statement or a block of statements.'],
  ['WV2018', 'error', 'expected `:` after `on {event}`', '§3.5', 'Handlers are written `on event: statement`.'],
  ['WV2019', 'error', 'empty interpolation `{}`', 'L-22', 'An interpolation must contain an expression; write `\\{\\}` for literal braces.'],
  ['WV2020', 'error', 'page options must be named arguments', 'G-5', 'Page options are written `page id "Title" (transition: fade) { … }`.'],
  // Names / types
  ['WV3001', 'error', 'unknown name `{name}`', '§9', 'The name is not declared in any visible scope.'],
  ['WV3002', 'error', '`{name}` is already declared (or conflicts with system component `{name}`)', 'N-1, M-6, M-7, S-1', 'Names must be unique in their scope; user components may not reuse system component names.'],
  ['WV3003', 'error', 'unknown component `{name}`', 'S-6', 'The element names neither a system component nor a user component in scope.'],
  ['WV3004', 'error', 'unknown type `{name}`', '§8.1', 'The type name is neither a builtin type nor a visible type alias.'],
  ['WV3005', 'error', 'type mismatch: expected `{expected}`, found `{found}`', '§8.4', 'The value is not assignable to the expected type.'],
  ['WV3006', 'error', 'unknown property `{prop}` on `{target}`', 'C-5, §5.1, G-5', 'The component, site block or page has no such property/option.'],
  ['WV3007', 'error', 'missing required property `{prop}` on `{target}`', 'C-1, §5.1', 'A required property (no default, not optional) was not provided.'],
  ['WV3008', 'error', 'invalid value `{value}` for `{prop}`; expected one of {values}', 'N-4', 'A bare identifier is not a member of the expected enum.'],
  ['WV3011', 'error', 'unknown event `{event}` on `{target}`', 'C-5', 'The component does not raise this event.'],
  ['WV3012', 'error', '`{fn}` expects {expected} argument(s), got {count} (or: `{fn}` is not callable)', 'G-20, §10.1', 'Wrong number of arguments, or a call of something that is not a builtin function.'],
  ['WV3013', 'error', 'cannot assign to `{name}`: only state can be assigned', '§7.2', 'Constants, parameters, loop variables and ambients are read-only.'],
  ['WV3014', 'error', 'unknown page `{id}`', '§7.3', '`navigate` takes a page id of this site or `next`, `prev`, `first`, `last`.'],
  ['WV3015', 'error', 'unknown action `{name}`', '§7.3', 'No action with this name is visible here.'],
  ['WV3016', 'error', 'cannot resolve import `{path}`', 'M-1, M-2', 'Relative paths must exist inside the project and carry an extension; packages must be official `@webster/` libraries.'],
  ['WV3017', 'error', '`{name}` is not declared in `{path}`', 'M-3', 'The imported module does not declare that name.'],
  ['WV3018', 'error', 'import cycle: {cycle}', 'M-5', 'Modules may not import each other cyclically.'],
  ['WV3019', 'error', 'cannot infer the type of `{name}`; add a type annotation', 'Y-5', 'Initialisers like `none` or `[]` do not determine a type.'],
  ['WV3020', 'error', '`{type}?` may be `none`; expected `{type}` (use `??` or `if_none`)', '§8.4 rule 3', 'An optional value is used where a non-optional one is required.'],
  ['WV3021', 'error', 'unknown field `{field}` on `{type}`', 'Y-3', 'The record type has no such field.'],
  ['WV3022', 'error', 'missing field `{field}` of `{type}`', 'Y-3', 'A record literal must provide every non-optional field.'],
  ['WV3023', 'error', 'duplicate key `{key}`', 'G-14, G-22', 'Argument keys, record keys and site members must be unique.'],
  ['WV3024', 'error', '`$event` is not available here', '§9.4', '`$event` exists only inside event handlers.'],
  ['WV3025', 'error', 'unknown slot `{slot}` on `{target}`', 'C-4', 'The component declares no such slot outlet.'],
  ['WV3026', 'error', '`{child}` is not allowed as a child of `{target}`', 'S-5', 'The component does not accept this kind of child (components.md).'],
  ['WV3027', 'error', 'component `{name}` uses itself: {cycle}', 'C-6', 'Components may not be recursive.'],
  ['WV3028', 'error', 'cyclic definition: {cycle}', 'Y-1, §9.7', 'Type aliases and constants must not be defined in terms of themselves.'],
  ['WV3029', 'warning', '`{name}` shadows {what}', 'N-1, N-3', 'A loop variable or parameter hides an outer name, or a bare identifier is read as an enum member.'],
  ['WV3030', 'error', '`{name}` is a reserved name', 'N-2, §9.6, S-1', 'Builtin names, statement keywords (for actions) and `next prev first last` (for pages) are reserved.'],
  ['WV3031', 'error', 'unknown platform action `{name}`', '§7.4', '`invoke` takes one of the 17 `webster.*` platform actions.'],
  ['WV3032', 'error', 'invalid argument `{arg}` for `{action}`: {reason}', 'P-1, P-5', 'Unknown or missing arguments, malformed constant ids or out-of-range constant values.'],
  ['WV3033', 'error', 'invalid `bind`: {reason}', '§8.6', 'Only bindable props accept `bind`, and the state type must equal the prop type.'],
  ['WV3034', 'error', '`{what}` must be a compile-time constant', '§9.7', 'Site members, page options, defaults, constants and Form ids must be constant expressions.'],
  ['WV3035', 'error', 'template `{name}`: {reason}', 'T-2, T-3', 'Template arguments are named, constant, and required parameters and data slots must be given.'],
  ['WV3036', 'error', 'invalid fill `{slot}`: {reason}', 'T-3', 'A fill must name a slot of the template, of the right kind, and appear once.'],
  ['WV3037', 'error', '`Element` cannot be used as a {what} type', '§8.1', '`Element` is only for slots.'],
  ['WV3038', 'error', '`{type}` cannot be converted to text', 'L-23', 'Text children and interpolations must be printable (scalars, enums or optionals of them).'],
  ['WV3039', 'error', 'operator `{op}` is not defined for `{left}` and `{right}`', '§8.5', 'The operand types are not supported by the operator.'],
  ['WV3040', 'warning', '`{name}` should be {convention}', 'L-7', 'Components and types are PascalCase; values, state, actions, events, slots, pages and props lowerCamelCase or snake_case.'],
  ['WV3041', 'info', '`{name}` is declared but never used', '§14.2', 'The declaration is never referenced.'],
  ['WV3042', 'error', 'value {value} out of range [{min}, {max}] for `{prop}`', '§5.1, P-5, §8.6', 'A constant is outside the allowed range or format (lengths of titles, tags, ids, numeric props).'],
  ['WV3043', 'warning', '`{prop}` usually takes `${expected}.*` tokens, found `${found}.*`', '§8.6', 'A token of a compatible but unusual category was used.'],
  ['WV3044', 'error', '`$result` used before any `invoke`', 'P-2', '`$result` is only available after an `invoke` in the same or an enclosing statement list.'],
  ['WV3045', 'error', '`{path}` is a `{kind}` file; cannot import {what} from it', 'M-3', '`import {}` takes `.wcomp` files, `import design` `.wdesign`, `import template` `.wtemplate`.'],
  ['WV3046', 'error', 'argument {n} of `{fn}` must be a constant field name', '§10.1', 'Field-name arguments of `count`, `sum`, `sort_by` and `filter_by` must be string literals.'],
  ['WV3047', 'error', '`{field}` is not a field of `{type}`', '§10.1', 'The field-name argument names no field of the record type.'],
  ['WV3049', 'error', '`{name}` is not a declared event of `{component}`', 'C-3', '`emit` must name an event declared with `event name(…)` in the same component.'],
  ['WV3050', 'error', 'page id `{id}` is longer than 64 characters', 'S-1', 'Page ids are stored as the server page key and are limited to 64 characters.'],
  // Design
  ['WV4001', 'error', 'unknown token `{token}`', 'D-3.7', 'The token is not defined in the resolved design chain.'],
  ['WV4002', 'error', 'token `{token}` has type `{found}`; expected `{expected}`', 'D-3.7, D-3.3', 'The token value type does not fit its use, or a motion token switches between duration and easing.'],
  ['WV4003', 'error', 'token alias cycle: {cycle}', 'D-4.16', 'Token references must not form a cycle.'],
  ['WV4004', 'error', 'token alias chain deeper than 16 hops: {path}', 'D-4.16', 'Alias chains are limited to 16 hops.'],
  ['WV4005', 'error', 'unknown mode `{mode}`; expected light, dark or highContrast', 'D-4.3', 'Mode names are a closed set.'],
  ['WV4006', 'error', 'unknown token category `{category}`', 'L-25, D-2.1, D-3.9', 'Categories are color space radius size font type shadow motion opacity z.'],
  ['WV4007', 'error', 'invalid design inheritance: {reason}', 'D-4.1, D-4.7', 'Unknown `extends` target, cycle, chain longer than 8, or duplicate design name.'],
  ['WV4008', 'error', 'invalid value for `{token}`: {reason}', 'D-3.1, D-4.5', 'The value or unit is not valid for the token category, or is not a constant.'],
  ['WV4009', 'error', 'value {value} out of range for `{token}` ({range})', 'D-3.2', 'The token value is outside the allowed range of its category.'],
  ['WV4010', 'error', 'token `{token}` is defined twice', 'D-4.3', 'A token may be defined once per design and mode block.'],
  ['WV4011', 'error', 'mode override for `{token}` without a base value', 'D-4.4', 'Modes override existing tokens; they do not introduce new ones.'],
  ['WV4020', 'warning', '[{mode}] {fg} on {bg}: {ratio}:1 < {threshold}:1', '§7.2', 'Text contrast is below 4.5:1 (7:1 for content pairs in highContrast).'],
  ['WV4021', 'error', '[{mode}] {fg} on {bg}: {ratio}:1 < 3:1', '§7.2', 'Text contrast is below 3:1.'],
  ['WV4022', 'warning', '[{mode}] {fg} on {bg}: {ratio}:1 < 3:1 (non-text)', '§7.2', 'Outline or focus colors have less than 3:1 contrast against surfaces.'],
  ['WV4023', 'warning', 'foreground {fg} on background {bg}: {ratio}:1', '§7.2', 'A statically known foreground/background combination at a use site has low contrast (error below 3:1).'],
  ['WV4024', 'warning', 'text over an image or video background without a scrim', '§7.2, D-13.9', 'Use the `overlay` scrim color behind text placed over media.'],
  ['WV4030', 'warning', '`{token}`: body text size {size} is below 14px', '§7.1', 'Body text should be at least 14px.'],
  ['WV4031', 'warning', 'text size {size} is below 12px', '§7.1', 'Text should be at least 12px.'],
  ['WV4032', 'error', 'text size {size} is below 10px', '§7.1', 'Text must be at least 10px.'],
  ['WV4033', 'warning', '`{token}`: body line height {line} is below 1.3', '§7.1', 'Body text should have a line height of at least 1.3.'],
  ['WV4034', 'error', '`{token}`: line height {line} is below 1.0', '§7.1', 'Line height must be at least 1.0.'],
  ['WV4035', 'warning', 'font family `{family}` is not in the font catalog and not a project asset', 'D-4.17', 'The family will render with the fallback stack.'],
  ['WV4040', 'info', 'design `{name}` is light-only (no `mode dark`)', 'D-4.12', 'Every design that owns colors must declare `mode dark` (an empty block opts in) to support dark mode.'],
  ['WV4041', 'warning', '`colorMode: dark` but design `{name}` does not support dark', 'D-8.4', 'The site renders light.'],
  ['WV4052', 'error', 'focal point outside [0, 1]', 'D-13.4', 'Focal coordinates are normalised to [0, 1].'],
  ['WV4053', 'warning', 'image ratio {ratio} outside 1:4 … 4:1', 'D-13.2', 'Extreme aspect ratios are not supported well.'],
  ['WV4060', 'warning', 'animation duration {ms}ms is longer than 2 000 ms', 'D-12.2', 'Non-looping animations should be at most 2 000 ms.'],
  ['WV4061', 'warning', 'autoplay or looping content without a pause control', 'D-12.3', 'Looping or auto-advancing content needs a pause affordance (WCAG 2.2.2).'],
  // Accessibility
  ['WV4101', 'error', '`{component}` requires `alt` unless `decorative: true`', '§12.1', 'Media needs a text alternative unless it is marked decorative.'],
  ['WV4102', 'error', '`{component}` requires an accessible name (`{prop}`)', '§12.1', 'Controls must have an accessible name.'],
  ['WV4103', 'warning', 'empty `alt` on `{component}`; use `decorative: true` for decorative media', '§12.1', 'An empty alt is ambiguous; mark decorative media explicitly.'],
  ['WV4104', 'error', '`{component}` requires `label`', '§12.1', 'Form inputs must have a label.'],
  ['WV4105', 'error', 'autoplaying `Video` must set `muted: true`', '§12.1', 'Autoplay is only allowed muted.'],
  ['WV4106', 'warning', 'heading level jumps from {from} to {to}', '§12.1', 'Do not skip heading levels within a page.'],
  ['WV4107', 'warning', 'page `{page}` has more than one level-1 heading', '§12.1', 'A page should have a single level-1 heading.'],
  ['WV4108', 'warning', 'tappable `{component}` has no accessible name', '§12.1', 'A tappable container needs a `label` or text content.'],
  ['WV4109', 'warning', 'touch target {size} is smaller than 44px', '§12.1', 'Interactive elements should be at least 44×44px.'],
  ['WV4110', 'warning', 'page `{page}` has an empty title', '§12.1', 'Page titles are announced by assistive technology and used in share cards.'],
  // Viewport
  ['WV4201', 'warning', 'the first page should start with `Section(fill: viewport)`', '§12.2', 'The first screen of a site should fill the viewport.'],
  ['WV4202', 'warning', 'page `{page}` has no content / site has no pages', 'S-3, §12.2', 'Pages should render content; a site needs at least one page (error).'],
  ['WV4203', 'warning', 'vertical `Scroll` inside a page conflicts with page paging', '§12.2', 'Pages already scroll vertically; nested vertical scrolling fights paging.'],
  ['WV4204', 'warning', 'width {width} exceeds the minimum canvas width (360px)', '§12.2', 'Fixed widths above 360px overflow narrow canvases.'],
  ['WV4205', 'info', '`navigate {page}` targets the current page', '§7.3', 'Navigating to the current page has no effect.'],
  ['WV4206', 'warning', '`navigate {dir}` on the {first/last} page has no effect', '§12.2', 'There is no next page after the last page (or previous before the first).'],
  ['WV4207', 'warning', 'stories should have at most 30 pages', '§12.2', 'Long stories are skipped by viewers.'],
  ['WV4208', 'warning', 'page `{page}` renders more than 5 000 nodes', '§12.2', 'Very large pages render slowly.'],
  // Security
  ['WV4301', 'error', 'URL scheme `{scheme}` is not allowed; use http, https, mailto, tel or webster', '§12.3', 'Only allow-listed schemes may appear in constant URLs.'],
  ['WV4302', 'error', '`{scheme}:` URLs are forbidden', '§12.3', '`javascript:`, `data:`, `file:`, `blob:` and `vbscript:` URLs are never allowed.'],
  ['WV4303', 'error', 'asset `{path}` is not part of the project ({reason})', '§12.3', 'Assets must be uploaded, project-relative, without `..` or schemes, and of an allowed extension.'],
  ['WV4304', 'error', 'external URL used as media source; upload the file and use `asset("…")`', '§12.3', 'Media sources must be project assets.'],
  ['WV4305', 'info', 'URL is checked at runtime', '§12.3', 'Non-constant URLs are checked by the runtime against the allow-list.'],
  ['WV4306', 'error', 'link with disallowed scheme in `RichText`', '§12.3', 'RichText links must use allow-listed schemes.'],
  ['WV4307', 'error', '`share url` requires an https URL', '§12.3', 'Only https URLs can be shared.'],
  ['WV4308', 'error', '`invoke` is not allowed in `{event}` handlers (requires a user gesture)', 'P-3', 'Platform actions require a user gesture.'],
  ['WV4309', 'warning', 'sites must not collect credentials or payment details (`{text}`)', '§12.3', 'Do not ask for passwords, PINs or card data in sites.'],
  ['WV4310', 'warning', '`{action}` is meant for business sites', 'P-4', 'Commerce actions require `kind: business`.'],
  // Other semantic
  ['WV4401', 'warning', 'condition is always {value}', '§12.4', 'The `if` condition is a compile-time constant.'],
  ['WV4402', 'warning', '`for` without `key`; items are identified by position', 'S-8', 'Give list items a stable identity with `key`.'],
  ['WV4403', 'error', 'duplicate key {key}', 'S-8', 'Static `for` keys must be unique.'],
  ['WV4404', 'info', 'page `{id}` overrides the template page', 'T-6', 'A site page with the id of a template page replaces it.'],
  ['WV4405', 'info', 'state `{name}` is never read', '§12.4', 'The state variable is never read.'],
  ['WV4406', 'info', 'unused import `{name}`', '§12.4', 'The imported name is never used.'],
  // Limits
  ['WV5001', 'error', 'file is {size} bytes; the limit is 512 KiB', '§13', 'Source files are limited to 512 KiB.'],
  ['WV5002', 'error', 'project has more than 200 files', '§13', 'Projects are limited to 200 source files.'],
  ['WV5003', 'error', 'nesting deeper than 64', '§13', 'The syntax tree may be at most 64 levels deep.'],
  ['WV5004', 'error', 'project has more than 20 000 syntax nodes', '§13', 'Projects are limited to 20 000 syntax nodes.'],
  ['WV5005', 'error', 'site has more than 50 pages', '§13', 'Sites are limited to 50 pages after template expansion.'],
  ['WV5006', 'error', 'string literal larger than 64 KiB', '§13, L-24', 'String literals are limited to 64 KiB (UTF-8).'],
  ['WV5007', 'error', 'bundle is {size} bytes; the limit is 2 MiB', '§13', 'Compressed bundles are limited to 2 MiB.'],
  ['WV5008', 'error', 'list literal has more than 5 000 items', '§13', 'List literals are limited to 5 000 items.'],
  ['WV5009', 'error', 'compilation exceeded 10 s', '§13', 'Compilation is aborted after the deadline.'],
  ['WV5010', 'error', 'generated WIR exceeds {limit}', '§13', 'The generated WIR exceeds a WIR limit (depth, node count or size).'],
  ['WV5011', 'error', 'project has more than 500 components', '§13', 'Projects are limited to 500 user components.'],
  ['WV5012', 'error', 'identifier longer than 128 characters', '§13', 'Identifiers are limited to 128 characters.'],
  ['WV5013', 'error', 'too many diagnostics; {count} more not reported', '§13, §14.1', 'At most 1 000 diagnostics are reported per compilation; the rest is summarised by this one (an error when an error was dropped, otherwise a warning).'],
  // Versions
  ['WV6001', 'error', 'language version {version} is not supported (supported major: {major})', 'V-2', 'The header names an unsupported major version.'],
  ['WV6002', 'error', 'language version {version} is newer than this compiler ({supported}); update WEBSTER', 'V-2', 'The header names a newer minor version than this compiler supports.'],
  ['WV6003', 'info', 'project mixes language versions {versions}; compiling as {effective}', 'V-3', 'Files declare different minor versions; the effective version is the maximum.'],
  ['WV6004', 'warning', '`{feature}` is deprecated since {since} and will be removed in {removal}', 'V-6', 'A deprecated feature is used.'],
  ['WV6005', 'error', '`{feature}` requires `webster {version}` or later in the header', 'V-3', 'A feature from a later minor version is used in a file with an older header.'],
  ['WV6006', 'error', 'WIR version {version} is not supported', 'V-4', 'The requested WIR output version is not supported.'],
];

export const DIAGNOSTICS: ReadonlyMap<string, DiagnosticInfo> = new Map(
  ROWS.map(([code, severity, template, rule, explanation]) => [code, { code, severity, template, rule, explanation }]),
);

/** All registered diagnostic codes, sorted. */
export function diagnosticCodes(): string[] {
  return [...DIAGNOSTICS.keys()].sort();
}

/** Long-form explanation of a diagnostic code (for `wv explain`, hovers and docs). */
export function explainDiagnostic(code: string): DiagnosticInfo | undefined {
  return DIAGNOSTICS.get(code.toUpperCase());
}

/** A diagnostic with a UTF-16 span, before conversion to the spec format. */
export interface RawDiagnostic {
  code: string;
  severity: Severity;
  message: string;
  file: string;
  span: Span;
  hint?: string;
}

/** Maximum number of diagnostics reported per compilation (language.md §13/§14.1); the rest is summarised by WV5013. */
export const MAX_DIAGNOSTICS = 1000;

/** Collects diagnostics for one compilation. */
export class DiagnosticBag {
  readonly items: RawDiagnostic[] = [];
  private readonly seen = new Set<string>();
  private summary: RawDiagnostic | undefined;
  private dropped = 0;
  /** Number of diagnostics a WV5013 summary stands for (so that merging per-file bags keeps the total). */
  private static readonly summarised = new WeakMap<RawDiagnostic, number>();

  add(code: string, file: string, span: Span, message: string, opts: { hint?: string; severity?: Severity } = {}): void {
    const info = DIAGNOSTICS.get(code);
    const severity = opts.severity ?? info?.severity ?? 'error';
    const key = `${code}|${file}|${span.start}|${span.end}|${message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.items.length >= MAX_DIAGNOSTICS) return this.drop(severity, 1, file, span);
    const d: RawDiagnostic = { code, severity, message: clampMessage(message), file, span };
    if (opts.hint !== undefined) d.hint = opts.hint;
    this.items.push(d);
  }

  /** Adds diagnostics collected by another bag (a file's parse), under this bag's cap. */
  merge(items: readonly RawDiagnostic[]): void {
    for (const d of items) {
      const n = DiagnosticBag.summarised.get(d);
      if (n !== undefined) {
        this.drop(d.severity, n, d.file, d.span);
        continue;
      }
      const key = `${d.code}|${d.file}|${d.span.start}|${d.span.end}|${d.message}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      if (this.items.length >= MAX_DIAGNOSTICS) this.drop(d.severity, 1, d.file, d.span);
      else this.items.push(d);
    }
  }

  // A flood (one diagnostic per token of a long line, …) is summarised by one WV5013: unbounded output cost the
  // sandbox its CPU and memory budget and stored megabytes of diagnostics per failed build (A10 S3-14). The summary
  // is an error as soon as one dropped diagnostic is, so `ok` never changes.
  private drop(severity: Severity, n: number, file: string, span: Span): void {
    this.dropped += n;
    if (!this.summary) {
      this.summary = { code: 'WV5013', severity: 'warning', message: '', file, span };
      this.items.push(this.summary);
    }
    if (severity === 'error') this.summary.severity = 'error';
    this.summary.message = `too many diagnostics; ${this.dropped} more not reported`;
    DiagnosticBag.summarised.set(this.summary, this.dropped);
  }

  get hasErrors(): boolean {
    return this.items.some((d) => d.severity === 'error');
  }

  errorCount(): number {
    let n = 0;
    for (const d of this.items) if (d.severity === 'error') n++;
    return n;
  }
}

/** Messages contain no source text longer than 80 characters (§14.1): long backticked snippets are shortened. */
function clampMessage(m: string): string {
  return m.replace(/`([^`]{81,})`/g, (_, s: string) => '`' + [...s].slice(0, 77).join('') + '…`');
}

/** Short printable form of user text for messages. */
export function snippet(s: string, max = 40): string {
  const cps = [...s];
  return cps.length > max ? cps.slice(0, max - 1).join('') + '…' : s;
}

/** Convert raw diagnostics to the spec format and sort them by file, then offset (§14.1). */
export function finalizeDiagnostics(raw: readonly RawDiagnostic[], maps: (file: string) => LineMap | undefined): Diagnostic[] {
  // Converted in source order, so that LineMap.position resumes its column scan instead of restarting at the line
  // start for every diagnostic (quadratic for many diagnostics on one long line).
  const ordered = raw.length > 1 ? [...raw].sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.span.start - b.span.start)) : raw;
  const out = ordered.map((d) => {
    const lm = maps(d.file);
    const range = lm
      ? lm.range(d.span)
      : { start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } };
    const diag: Diagnostic = { code: d.code, severity: d.severity, message: d.message, file: d.file, range };
    if (d.hint !== undefined) diag.hint = d.hint;
    return diag;
  });
  out.sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.range.start.offset !== b.range.start.offset) return a.range.start.offset - b.range.start.offset;
    if (a.range.end.offset !== b.range.end.offset) return a.range.end.offset - b.range.end.offset;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
  return out;
}
