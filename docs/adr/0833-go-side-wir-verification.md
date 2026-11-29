# ADR-0833: Go-side closed-world verification of every stored bundle

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (Stage C, area S3)
- Amends: ADR-0651 §3 (verification before storing), implements wir.md W-3/W-4 and §9.3 step 8 on the server

## Context

`compile.DecodeBundle` re-checked size, gzip, UTF-8, canonical form, envelope, hashes and the manifest, but skipped
`validateWir` "because it ran inside the sandbox". That process is exactly what the sandbox distrusts. A10 forged
bundles as a compromised compiler would — canonical, correctly hashed, with a manifest recomputed from the WIR — and
all 31 malicious variants were accepted: unknown node kinds (`{n:"html"}`), unknown components (`Script`),
`onclick`/`linkHref` props, `javascript:`/`data:`/`blob:` URL literals, userinfo URLs, invented statements
(`fetch`) and platform actions (`webster.admin.deleteUser`, `webster.dm.send`), `{k:"js"}` expressions, `eval`
builtins, recursive components, 70-deep trees, 70 000-character strings, CSS-breaking font family names, asset paths
`../../etc/passwd` / `https://…`, and 51 pages. Running the new check over every sample, seed site, starter and test
project also found a real compiler-output bug: the official `gallery` template put an unknown `label` prop on `Box`
(the compiler suppresses diagnostics inside stdlib/template code).

## Decision

1. `compile.VerifyWIR` (wirverify.go) is step 8 of `DecodeBundle`. It walks the document once and enforces:
   exact shapes (no unknown properties) for the document, site, design, types, declarations, components, pages,
   nodes, expressions, statements and targets; closed discriminators and enums; system components with **their
   registry props, events and slots**; user components exist, props ⊆ params, events/slots declared, `emit`/`slot`
   only in components, acyclic use graph, no shadowing of system names; `invoke` ∈ the 17 platform actions; builtins
   and arity; URL literals (`t:"url"`, literals of url-typed props, `open`/`share url`) with the allowed schemes, no
   userinfo, no control/invisible characters, ≤ 2 048; asset ids/paths; font family names safe for CSS; limits of
   wir.md §10 (render/expression depth 64, 200 000 nodes, 50 pages, 500 components, 1 000 assets, 2 000 tokens,
   strings ≤ 65 536 UTF-16 units). Violations are `invalid_wir` with a JSON pointer.
2. The closed sets come from `@webster/wir` and `@webster/components` through a generated, embedded
   `compile/wirsets.json` (`node server/internal/compile/gen/wirsets.mjs`); `TestWirSetsInSync` fails when it is
   stale.
3. Scope referential rules that cannot lead to a privilege (variable scopes, type-alias acyclicity, token existence)
   stay with `validateWir`, which the runtime runs again on every load (it already refused all tested documents).
4. The `gallery` template is fixed, and `packages/templates` tests now check every starter's WIR against the
   registry, since compiler diagnostics in stdlib code are suppressed by design.

## Consequences

- A compiler bug or a tampered CLI cannot store anything outside WIR 1.0; such builds fail as `internal` (WV0001)
  with the pointer logged.
- Adding a component, prop, event, builtin or platform action requires regenerating `wirsets.json` (the sync test
  says so). Stored bundles are not re-verified on read; they were produced before this check and the runtime
  re-validates them.

## Addendum (A10 S3, second round): constant URLs inside expressions

The URL policy used to apply only to a bare `lit` in a url position. It now applies to every URL fixed by constants
(`wirurl.go`): `str` parts are folded (also across nested constant `str`/`lit` parts), both branches of `cond`,
`url(…)` and `if_none(…)` are followed, a constant scheme prefix before a variable part is checked (`"javascript:" +
x`, `"https://a@" + x`), and list/record literals are walked along the registry type of the prop
(`SocialLinks.links: list<{ kind: string, url: url, … }>`), for url-typed props as well as `open` and `share url`.
URLs whose scheme is only known at run time stay the runtime's check (`checkUrl`/`checkShareUrl`), which remains
authoritative. Record keys named like `Object.prototype` members (`__proto__`, `constructor`) are legitimate data
(the compiler emits them since A10 S3-19), so the verifier accepts them; the runtime stores them as own fields.
