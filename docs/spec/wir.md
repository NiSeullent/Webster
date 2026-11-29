# WIR 1.0 — Webster Intermediate Representation and the `.wvb` Bundle

Status: **normative**. Owner: language contract (A01). Implementation: `packages/wir` (`@webster/wir`):
`types.ts` (TypeScript mirror), `schema.ts` (JSON Schema 2020-12, also emitted as `dist/wir.schema.json` and
`dist/wvb.schema.json`), `validate.ts` (zero-dependency validator), `canonical.ts`, `bundle.ts`, `limits.ts`.
Fixtures: `packages/wir/fixtures/{valid,invalid}`.

The key words MUST, MUST NOT, SHOULD, MAY are used as in RFC 2119.

---

## 1. Purpose and principles

WIR is the only artefact the runtime executes. It is produced by the compiler (`packages/wview-lang`, language.md
§17) — on the server always by the server's own compiler subprocess, never trusted from clients (00-brief.md §4).

- **W-1 Data only.** WIR is plain JSON. It contains no code, no HTML, no URLs that the runtime fetches other than
  asset references, and no source text beyond string literals.
- **W-2 Resolved.** Names are resolved: every variable reference carries its scope; imports, templates and type
  inference are gone; enum literals are explicit; design tokens are resolved into tables while token *references*
  stay symbolic.
- **W-3 Closed sets.** Node kinds (`n`), expression kinds (`k`), statement kinds (`s`), type kinds (`t`), builtins
  and platform actions are closed sets per WIR version. Unknown kinds or properties make a document invalid.
- **W-4 Validated twice.** Producers MUST validate before encoding; consumers (runtime, server, CLI) MUST validate
  after decoding (`decodeBundle` does both hash verification and validation).

## 2. Conventions

- Discriminators: render-tree nodes `n`, expressions `k`, statements `s`, types `t`, token values `$t`.
- Optional properties are **omitted**, never `null` (the only `null` in WIR is `{k:"lit",t:"none","v":null}`).
- Unknown properties are invalid (`additionalProperties: false` everywhere except maps).
- Identifiers match `[A-Za-z_][A-Za-z0-9_]*`. Module-qualified names (constants/components/types imported from
  modules) match `ident("::"ident)*`, e.g. `cards::ProjectCard`.
- Error paths in validation results are JSON Pointers (RFC 6901).
- Source spans (optional on pages and nodes): `span: [fileIndex, line, col]`, `fileIndex` into `sources`.

## 3. Document

```json
{
  "wir": "1.0",
  "lang": "1.0",
  "site": { … },
  "design": { … },
  "types": { "Project": { … } },
  "consts": [ … ],
  "state": [ … ],
  "actions": [ … ],
  "components": { "ProjectCard": { … } },
  "pages": [ … ],
  "assets": [ … ],
  "sources": ["main.wview", "cards.wcomp"]
}
```

| Field | Type | Rules |
|---|---|---|
| `wir` | `"1.0"` | WIR version; decoders reject other majors |
| `lang` | `"MAJOR.MINOR"` | effective language version (language.md V-3) |
| `site` | Site | §3.1 |
| `design` | Design | §3.2 |
| `types` | map name → Type | type aliases; acyclic |
| `consts` | Const[] | **dependency order**: each value may reference only earlier consts |
| `state` | StateVar[] | site state; initialisers may read consts and earlier site state |
| `actions` | Action[] | site actions |
| `components` | map name → Component | keyed by component name; the key equals `name` |
| `pages` | Page[] | 1–50, in display order |
| `assets` | Asset[] | every asset referenced by `{k:"asset"}`, fonts and `site.cover` |
| `sources` | string[] | optional; project-relative paths for spans |

### 3.1 Site

```json
{ "title": "Jane Doe", "description": "Seoul-based designer", "kind": "profile", "lang": "ko-KR",
  "visibility": "public", "cover": { "k": "asset", "id": "a0" }, "tags": ["design"],
  "template": { "name": "Portfolio", "from": "@webster/templates/portfolio" }, "storyHours": 24 }
```

`title` (1–120), `kind` (`profile|story|portfolio|business|page`) and `lang` (BCP 47) are required. `description` ≤ 500;
`tags` ≤ 10, each 1–40 chars, lowercase, no whitespace/`#`/`,`/`/` (same limits as the API and `sites`/`tags` tables). Page
`title` ≤ 120.
`storyHours` (1–168) only for `kind: "story"`. `visibility` is the author's requested default; the server's policy
is authoritative. `template` is provenance only (templates are expanded at compile time). `colorMode` lives in
`design.colorMode` (design.md D-8.4).

### 3.2 Design

Shape and semantics are owned by design.md §8.2; WIR fixes the encoding:

```json
{
  "name": "Sunset", "chain": ["base", "Sunset"], "baseVersion": "1.0",
  "supports": { "dark": true }, "colorMode": "auto",
  "tokens": {
    "color.primary": { "$t": "color", "hex": "#FF5A36FF" },
    "space.md": { "$t": "length", "value": 16, "unit": "px" },
    "font.body": ["Inter", "system-ui"],
    "type.body": { "family": ["Inter"], "size": { "$t": "length", "value": 16, "unit": "px" }, "weight": 400,
                   "line": 1.5, "tracking": { "$t": "length", "value": 0, "unit": "em" }, "italic": false },
    "shadow.card": [ { "x": {"$t":"length","value":0,"unit":"px"}, "y": {"$t":"length","value":4,"unit":"px"},
                       "blur": {"$t":"length","value":20,"unit":"px"}, "spread": {"$t":"length","value":0,"unit":"px"},
                       "color": {"$t":"color","hex":"#00000014"} } ],
    "motion.fast": { "$t": "duration", "ms": 120 },
    "motion.standard": "cubic-bezier(0.2,0,0,1)",
    "opacity.disabled": 0.4,
    "z.overlay": 10
  },
  "modes": { "dark": { "color.surface": { "$t": "color", "hex": "#121110FF" } } },
  "fonts": [ { "family": "Inter", "source": "catalog", "weights": [400], "italic": false } ]
}
```

| Field | Rules |
|---|---|
| `name` | identifier; `chain` ends with it |
| `chain` | 1–9 design names, `base` first |
| `baseVersion` | `"MAJOR.MINOR"` of the base theme |
| `supports.dark` | bool; when false, `modes` MUST NOT contain `dark` or `dark+highContrast` |
| `colorMode` | `auto \| light \| dark` |
| `tokens` | complete resolved light table, keys `category.name` |
| `modes` | sparse overrides keyed `dark`, `highContrast`, `dark+highContrast`; every key MUST exist in `tokens` |
| `fonts` | `{ family, source: "catalog" \| "asset", ref? (asset id, required for asset), weights: int[], italic }` |

Token value encoding per category (identical to host.ts RenderValue encodings):

| Category | Encoding |
|---|---|
| `color` | `{ "$t": "color", "hex": "#RRGGBBAA" }` (uppercase) |
| `space`, `radius`, `size` | `{ "$t": "length", "value": n, "unit": "px" \| … }` |
| `font` | `["Family", …]` (a bare string is accepted) |
| `type` | `{ family, size: Length, weight, line, tracking?: Length, italic?: bool }` |
| `shadow` | list of `{ x, y, blur, spread: Length, color: Color }` (≤ 8; `[]` = none) |
| `motion` | `{ "$t": "duration", "ms": int }` or easing string `linear` / `cubic-bezier(a,b,c,d)` |
| `opacity` | number in [0, 1] |
| `z` | integer |

At most 2 000 token entries (base + modes).

### 3.3 Assets

```json
{ "id": "ast_01JA0Z6Y3B8N5Q2W7E4R9T1Y6U", "path": "me.jpg", "kind": "image", "mime": "image/jpeg",
  "sha256": "…64 hex…", "bytes": 182344, "width": 800, "height": 800, "alt": "Jane", "placeholder": "LEHV6nWB2y",
  "dominant": "#C8A27AFF" }
```

- **W-5** `id` is `ast_<ULID>` in **published** bundles (the server compiles with its asset map) or a compiler-local
  `a<N>` in preview/unpublished builds, where hosts resolve the asset through `path` (`preview:<path>` in
  `AssetValue.ref`). `path` is project-relative (no leading `/`, no `..`, no scheme). `kind` ∈
  `image|video|audio|font|file`. Ids are unique. At most 1 000 assets.

### 3.4 Declarations

```json
{ "name": "liked", "type": { "t": "bool" }, "init": { "k": "lit", "t": "bool", "v": false } }   // StateVar
{ "name": "projects", "type": { "t": "list", "of": { "t": "ref", "name": "Project" } }, "value": { … } } // Const
{ "name": "pick", "params": [ { "name": "id", "type": { "t": "string" } } ], "body": [ … ] }         // Action
{ "name": "compact", "type": { "t": "bool" }, "default": { "k": "lit", "t": "bool", "v": false } }  // Param
```

A param without `default` whose type is not `optional` is required.

### 3.5 Component

```json
{
  "name": "ProjectCard",
  "params": [ { "name": "project", "type": { "t": "ref", "name": "Project" } } ],
  "events": [ { "name": "select", "params": [ { "name": "id", "type": { "t": "string" } } ] } ],
  "slots": ["default"],
  "state": [ { "name": "hover", "type": { "t": "bool" }, "init": { "k": "lit", "t": "bool", "v": false } } ],
  "actions": [ { "name": "pick", "params": [], "body": [ { "s": "emit", "event": "select", "payload": { "id": … } } ] } ],
  "body": [ { "n": "el", "type": "Card", "props": { }, "children": [ … ] } ],
  "source": 1
}
```

- **W-6** The component use graph MUST be acyclic. Inside a component only scopes `const`, `prop`, `comp`, `local`
  are accessible; slot outlets (`{n:"slot"}`) MUST name a declared slot; `emit` MUST name a declared event and its
  payload keys MUST equal the event's param names.

### 3.6 Page

```json
{ "id": "home", "title": "Home", "slug": "home", "options": { "transition": "slide", "colorMode": "dark", "hidden": false },
  "state": [], "actions": [], "body": [ … ], "span": [0, 20, 1] }
```

`id`: identifier of at most 64 characters (`[A-Za-z_][A-Za-z0-9_]{0,63}`, the server's page key), unique, not
`next|prev|first|last`. `slug`: `[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?`, unique. Wherever host.ts or runtime.md say `pageId`
without `pag_`, they mean this id.
`options.transition` ∈ `auto|none|slide|fade|zoom`; `options.colorMode` ∈ `auto|light|dark` (design.md D-9.0).

## 4. Types

| Shape | Meaning |
|---|---|
| `{ "t": "bool" \| "int" \| "float" \| "string" \| "color" \| "length" \| "duration" \| "angle" \| "url" \| "image" \| "video" \| "audio" \| "asset" \| "shadow" \| "textstyle" \| "element" \| "none" }` | builtin |
| `{ "t": "list", "of": T }`, `{ "t": "map", "of": T }`, `{ "t": "optional", "of": T }` | constructors |
| `{ "t": "record", "fields": { "a": T } }` | record (optional fields have optional types) |
| `{ "t": "union", "members": [T, …] }` | ≥ 2 members, at most one non-literal |
| `{ "t": "literal", "value": "center" }` | string literal type |
| `{ "t": "ref", "name": "Project" }` | alias in `types` |

Types are informational for the runtime (used for snapshot validation and diagnostics); the compiler has already
type-checked the program.

## 5. Expressions

| `k` | Shape | Example source | Notes |
|---|---|---|---|
| `lit` | `{ k, t, v }` (+ `unit` for length) | see below | |
| `var` | `{ k:"var", scope, name }` | `liked` | scope ∈ `const site page prop comp local` (§6.3) |
| `event` | `{ k:"event" }` | `$event` | handlers only |
| `result` | `{ k:"result" }` | `$result` | statements only (handlers and actions) |
| `viewer` | `{ k:"viewer" }` | `$viewer` | not in consts |
| `siteinfo` | `{ k:"siteinfo" }` | `$site` | not in consts |
| `tok` | `{ k:"tok", cat, name }` | `$color.primary` | key `cat.name` MUST exist in `design.tokens` |
| `asset` | `{ k:"asset", id }` | `asset("me.jpg")` | id MUST exist in `assets` |
| `get` | `{ k:"get", obj, key, opt? }` | `p.title`, `p?.title` (`opt: true`) | |
| `idx` | `{ k:"idx", obj, index }` | `xs[0]`, `xs.0` | |
| `un` | `{ k:"un", op: "!" \| "neg", x }` | `!a`, `-n` | |
| `bin` | `{ k:"bin", op, l, r }` | `a + b` | op ∈ `+ - * / % == != < <= > >= && \|\| ??` |
| `cond` | `{ k:"cond", test, then, else }` | `a ? b : c` | |
| `list` | `{ k:"list", items }` | `[1, 2]` | |
| `rec` | `{ k:"rec", fields }` | `{ a: 1 }` | |
| `str` | `{ k:"str", parts: (string \| Expr)[] }` | `"Hi {name}"` | parts converted with `str()` |
| `call` | `{ k:"call", fn, args }` | `len(xs)` | builtin name (closed list), arity checked |

Literals (`k: "lit"`):

| `t` | `v` | Example |
|---|---|---|
| `none` | `null` | `none` |
| `bool` | boolean | `true` |
| `int` | safe integer | `42` |
| `float` | finite number | `1.5` |
| `string` | string | `"x"` |
| `color` | `#RRGGBBAA` uppercase | `#FF5A36` → `"#FF5A36FF"` |
| `length` | number, plus `unit` ∈ `px % vw vh svh fr em` | `{ "k":"lit","t":"length","v":16,"unit":"px" }` |
| `duration` | integer ms | `0.3s` → `300` |
| `angle` | degrees | `45deg` → `45` |
| `url` | absolute URL, lowercase allowed scheme (`http https mailto tel webster`) | `"https://x.y"` checked against `url` |
| `enum` | identifier text | `center` in `align: center` |

Builtins allowed in `call.fn`: `len upper lower trim concat join split contains starts_with ends_with replace slice
reverse min max abs round floor ceil clamp format_number format_date now today url rgba mix if_none is_none range keys
values count sum sort sort_by filter_by first last str to_int to_float px` (arity table: `BUILTINS` in
`packages/wir/src/builtins.ts`). `count`, `sum`, `sort_by`, `filter_by` field-name arguments MUST be string literals.
`asset()` never appears (resolved to `{k:"asset"}`).

## 6. Statements, targets and scopes

### 6.1 Targets

`{ "scope": "site" | "page" | "comp", "name": "todos", "path": [ { "key": "done" }, { "index": Expr } ] }` — a state
variable plus an optional path. Valid target scopes: in site actions `site`; in pages `site`, `page`; in components
`comp`.

### 6.2 Statements

| `s` | Shape | Source |
|---|---|---|
| `set` | `{ s, target, value }` | `set count = count + 1` |
| `toggle` | `{ s, target }` | `toggle liked` |
| `append` | `{ s, target, value }` | `append t to todos` |
| `remove` | `{ s, target, value }` or `{ s, target, at }` (exactly one) | `remove t from todos`, `remove at 0 from todos` |
| `navigate` | `{ s, to: "page", page }` or `{ s, to: "next" \| "prev" \| "first" \| "last" }` | `navigate about`, `navigate next` |
| `open` | `{ s, url }` | `open p.link ?? "https://…"` |
| `share` | `{ s, target: "site" \| "page" \| "story" }` or `{ s, target: "url", url }` | `share site` |
| `copy` | `{ s, value }` | `copy "code"` |
| `toast` | `{ s, message, tone? }` | `toast "Saved" tone success` |
| `emit` | `{ s, event, payload: { param: Expr } }` | `emit select(p.id)` |
| `call` | `{ s, scope: "site" \| "page" \| "comp", action, args: Expr[] }` | `pick()` (args positional, arity = params) |
| `invoke` | `{ s, action: PlatformActionName, args: { name: Expr } }` | `invoke webster.cart.add(productId: p.id)` |
| `if` | `{ s, branches: [ { test, body } ], else? }` | `if a { … } else { … }` |

A handler (`on` map value) is a statement list. `navigate.page` MUST be an existing page id. `invoke.action` MUST be
one of `PLATFORM_ACTIONS` (host.ts); argument records are validated by the runtime against `PlatformActionArgs`.

### 6.3 Scope accessibility (validator rules)

| Context | Readable scopes | Ambients |
|---|---|---|
| `consts[i].value` | `const` (indices < i only) | none |
| site `state[i].init` | `const`, `site` (earlier entries only) | `$viewer`, `$site` |
| site `actions` | `const`, `site`, `local` (params) | `$result`, `$viewer`, `$site` |
| page `state[i].init` | `const`, `site`, `page` (earlier only) | `$viewer`, `$site` |
| page body, page actions | `const`, `site`, `page`, `local` | `$viewer`, `$site`; `$event` in handlers; `$result` in statements |
| component param defaults | `const` | none |
| component `state[i].init` | `const`, `prop`, `comp` (earlier only) | `$viewer`, `$site` |
| component body / actions | `const`, `prop`, `comp`, `local` | as page body |

`local` names are bound by enclosing `for` nodes (`as`, `index`) and action params. Slot fills inside a `use` node are
validated in the caller's context.

## 7. Render tree nodes

| `n` | Shape | Notes |
|---|---|---|
| `el` | `{ n:"el", type, props, key?, on?, children?, slots?, span? }` | `type` is a system component name (validated against `@webster/components` when a predicate is supplied). `props` values are Expr or `{k:"bind", target}`. `on`: event → statements. `slots`: name → nodes (system components with slots, e.g. `Card.media`). |
| `use` | `{ n:"use", component, props, key?, on?, slots?, span? }` | user component instance; `props` ⊆ params and all required params present; `on` keys ⊆ declared events; `slots` keys ⊆ declared slots (`default` for unnamed content) |
| `text` | `{ n:"text", value: Expr }` | text run (the runtime emits `#text` RenderNodes) |
| `if` | `{ n:"if", branches: [ { test, body } ], else? }` | |
| `for` | `{ n:"for", each, as, index?, key?, body }` | `key` evaluated with `as`/`index` bound |
| `slot` | `{ n:"slot", name, fallback? }` | only in component bodies |

### 7.1 Forms

- **W-7** An `el` node of type `Form` MUST have `props.id` = `{k:"lit", t:"string", v}` with `v` matching
  `[a-zA-Z][a-zA-Z0-9_-]{0,63}`. `declaredForms(doc)` returns the sorted, de-duplicated set of these ids (pages and components).
- **W-8** An `invoke` of `webster.form.submit` whose `args.formId` is a string literal MUST name a declared form. A non-literal
  `formId` is checked at runtime against `manifest.forms` (runtime.md §7.3) and by the server (R-7.7).

Example (from `fixtures/valid/profile-basic.wir.json`):

```json
{ "n": "el", "type": "Button",
  "props": { "label": { "k": "cond", "test": { "k": "var", "scope": "site", "name": "liked" },
                        "then": { "k": "lit", "t": "string", "v": "Liked" }, "else": { "k": "lit", "t": "string", "v": "Like" } } },
  "on": { "tap": [ { "s": "toggle", "target": { "scope": "site", "name": "liked" } } ] } }
```

## 8. Validation (`validateWir`)

`validateWir(doc, { isSystemComponent?, maxErrors? }) → { ok, errors: [{ path, message }] }` never throws. It
performs: (1) a generic JSON pass (plain objects/arrays, finite numbers, JSON depth ≤ 256, strings ≤ 64 Ki units);
(2) a structural pass (exact shapes of §3–§7, no unknown properties); (3) referential checks — scopes (§6.3), names of
consts/state/params/locals, targets, actions and arity, pages, components (existence, params, events, slots,
recursion), assets, tokens, builtins and arity, literal-only field arguments, platform actions, URL literal schemes,
design consistency (chain, mode keys, `supports.dark`, mode keys ⊆ base table, fonts), duplicate ids/slugs/names;
(4) limits (§10). `assertWir` throws `WirValidationError`. The JSON Schema accepts every document `validateWir`
accepts (the reverse does not hold: the schema has no referential rules).

## 9. The `.wvb` bundle

### 9.1 Canonical JSON

The bundle payload is **canonical JSON**, RFC 8785 (JCS) compatible for every value WIR permits:

- object members sorted by key, comparing UTF-16 code units;
- no insignificant whitespace;
- strings serialised as ECMAScript `JSON.stringify` does (escapes `"` `\` and U+0000–U+001F, `\b \f \n \r \t` short
  forms, lone surrogates as `\uDXXX`); no escaping of `/` or non-ASCII;
- numbers in ECMAScript `Number::toString` form (`1e+21`, `1e-7`, `0.1`); `-0` → `0`; NaN/Infinity are invalid;
- UTF-8 encoding of the resulting text, no BOM.

### 9.2 Envelope

```json
{
  "format": "wvb",
  "version": 1,
  "manifest": {
    "wir": "1.0",
    "siteId": "sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4",
    "buildId": "bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5",
    "minRuntime": "1.0.0",
    "compiler": { "name": "@webster/wview-lang", "version": "1.0.0" },
    "sourceHash": "…64 hex…",
    "contentHash": "…64 hex…",
    "sizes": { "wir": 18234, "sources": 5120 },
    "assets": [ { "id": "a0", "path": "me.jpg", "sha256": "…", "mime": "image/jpeg", "bytes": 182344 } ],
    "pages": [ { "id": "home", "title": "Home" } ],
    "components": ["Avatar", "Button", "Section"],
    "forms": []
  },
  "wir": { … }
}
```

| Field | Required | Rules |
|---|---|---|
| `format` | yes | `"wvb"` |
| `version` | yes | `1` (envelope version) |
| `manifest.wir` | yes | equals `wir.wir` |
| `manifest.siteId` | no | `sit_<ULID>` (set by the server) |
| `manifest.buildId` | no | `bld_<ULID>` (set by the server) |
| `manifest.minRuntime` | no | `MAJOR.MINOR.PATCH` |
| `manifest.compiler` | yes | `{ name, version }` |
| `manifest.sourceHash` | yes | sha256 hex of the canonical source set (§9.4) |
| `manifest.contentHash` | yes | **sha256 hex of the canonical JSON bytes of `wir`** (the runtime's `integrity`) |
| `manifest.sizes` | yes | `{ wir: byte length of canonical wir, sources: total source bytes }` |
| `manifest.assets` | yes | `[{ id, path, sha256?, mime?, bytes? }]`, equal (same order, same values) to `wir.assets` projections |
| `manifest.pages` | yes | `[{ id, title }]` equal to `wir.pages` |
| `manifest.components` | yes | sorted unique system component names used (`el` types) in pages and components |
| `manifest.forms` | yes | `declaredForms(wir)` (§7.1): sorted unique `Form` ids; the server's allow-list for `webster.form.submit` |

Runtime field correspondence (runtime.md §3.2): `integrity` = `contentHash`; `wirVersion` = `manifest.wir`.

### 9.3 Encoding and decoding

**Encode** (`encodeBundle(wir, opts)`): validate `wir` (fail → `invalid_wir`); build the manifest; serialise the
envelope canonically; refuse more than 16 MiB uncompressed; gzip (RFC 1952, deflate, default level 9) with
**MTIME = 0**, no FNAME/FCOMMENT/FHCRC, so equal inputs give byte-identical bundles; refuse more than 2 MiB compressed.

**Decode** (`decodeBundle(bytes, opts)`) MUST, in order, and fail closed with a `BundleError` code:

1. `too_large` — compressed size > 2 MiB;
2. `bad_gzip` / `too_large_uncompressed` — invalid gzip, or more than 16 MiB decompressed (checked on the ISIZE
   trailer **and** while streaming, so lying trailers and gzip bombs are rejected);
3. `bad_utf8` — strict UTF-8; `bad_json` — JSON parse;
4. `not_canonical` — the payload bytes MUST equal the canonical serialisation of the parsed value (rejects duplicate
   keys, reordering, whitespace);
5. `bad_envelope` / `unsupported_version` — envelope and manifest shapes; `format`, `version`, `manifest.wir`;
6. `hash_mismatch` — `sha256(canonical(wir))` ≠ `manifest.contentHash`, or ≠ the out-of-band expected hash
   (`expectContentHash`, from the API build record — runtime.md R-3.1);
7. `manifest_mismatch` — `sizes.wir`, `siteId`/`buildId` expectations, `pages`, `assets`, `components`, `forms`;
8. `invalid_wir` — `validateWir` fails.

The library is synchronous, has no Node built-ins (fflate + pure TypeScript SHA-256) and runs identically in browsers,
Node and React Native/Hermes. The Go server MUST implement the same decode checks (it may call the CLI instead).

### 9.4 Source hash

`sourceHash` = sha256 hex of the canonical JSON of `[{ "path": p, "sha256": sha256hex(bytes of file p) }, …]` over all
project source files sorted by path (UTF-16 code unit order), paths project-relative with `/`. Assets are not
included (they are covered by `assets[].sha256`).

## 10. Limits

`WIR_LIMITS` (`packages/wir/src/limits.ts`), enforced by `validateWir` / the codec:

| Limit | Value |
|---|---|
| bundle (compressed) | 2 MiB |
| envelope (uncompressed canonical JSON) | 16 MiB |
| JSON nesting depth | 256 |
| render-tree depth (`el/use/if/for/slot` nesting) | 64 |
| expression depth | 64 |
| total nodes + expressions + statements | 200 000 |
| pages | 50 |
| components | 500 |
| assets | 1 000 |
| design tokens (base + modes) | 2 000 |
| any string value | 65 536 UTF-16 code units |

`COMPILER_LIMITS` and `RUNTIME_LIMITS` in the same module mirror language.md §13 and runtime.md.

## 11. Compiler mapping (normative summary)

| Source | WIR |
|---|---|
| `site { … }` | `site` (+ `design.colorMode` from `colorMode`) |
| `type T = …` | `types.T` (module types `module::T`) |
| `const x = e` | `consts[]` in dependency order; foldable constants MAY be inlined at use sites |
| `state { … }` | `state[]` / `page.state[]` / `component.state[]` |
| `action a(p) { … }` | `actions[]` / `page.actions[]` / `component.actions[]` |
| `Name(args) { children }` system | `{n:"el"}`; `bind x` → `{k:"bind",target}`; `on e: …` → `on.e` |
| user component use | `{n:"use"}`; non-`fill` children → `slots.default`; `fill s { }` → `slots.s` |
| `fill s { }` inside a system component | `el.slots.s` |
| text child / string | `{n:"text", value}`; interpolation → `{k:"str"}` |
| `if` / `for` / `slot` | `{n:"if"}` / `{n:"for"}` / `{n:"slot"}` |
| bare enum identifier | `{k:"lit",t:"enum"}` |
| `$cat.name` | `{k:"tok"}` (composite members via `get`/`idx`) |
| `$event` `$result` `$viewer` `$site` | `{k:"event"}` `{k:"result"}` `{k:"viewer"}` `{k:"siteinfo"}` |
| `asset("p")` | `{k:"asset", id}` + `assets[]` entry |
| constant string where `url` is expected | `{k:"lit",t:"url"}` (scheme lower-cased) |
| `x.N` | `{k:"idx"}` |
| `actionName(args)` / `call` | `{s:"call", scope, action, args}` (named args reordered to params) |
| `emit e(args)` | `{s:"emit", payload}` (positional args named by event params) |
| templates | expanded; `site.template` provenance |

## 12. Fixtures

`packages/wir/fixtures/valid`: `profile-basic` (profile site, state + toggle, `$viewer`), `portfolio-components`
(for loop with key/index, user component with event, slot, `emit`, `call`), `business-shop` (ProductCard + BuyButton,
`invoke webster.cart.add` and `$result`, `webster.checkout`, a `Form` with bound fields and `webster.form.submit`), `story-three-pages` (story site, 3 pages, `navigate`,
`$site`). `fixtures/invalid`: `scopes-and-names`, `structure`, `references`, each with an `.expect.json` listing
required `{ path, contains }` errors. `fixtures/sources/<name>/` holds informative, grammar-checked Webster View sources
for each valid fixture (ADR-0001 §5). Run `pnpm --filter @webster/wir test`.
