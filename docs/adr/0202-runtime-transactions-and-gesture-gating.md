# ADR 0202 — Runtime transactions, awaited `invoke`, user-activation gating, `#text` nodes

- Status: Accepted (contract phase)
- Date: 2026-11-29
- Owner: design/viewport/runtime contract author
- Affects: `packages/runtime`, `packages/wview-lang` (statement semantics, `$result`), renderers, every `PlatformHost`
- Spec: `docs/spec/runtime.md` §4, §6, §7

## Context

The statement set is closed (shared facts 2), but the brief does not define atomicity, effect ordering, how a handler learns
the outcome of `invoke`, or how to stop sites from triggering platform actions without the viewer's intent. It also says
`RenderNode.type` is "always an official system component name", which leaves no representation for literal text runs.

## Decision

1. **Segments as transactions.** A handler run is split at `invoke` (the only await point). Each segment commits
   atomically, and then its queued effects flush in program order. A faulting statement rolls back the current segment only.
2. **Awaited `invoke` with `$result`.** Statements after `invoke` run once the host settles, with
   `$result = { ok, data?, code?, message? }`. (The language spec owns the surface syntax; `$result` is the runtime binding.)
3. **Re-entrancy guard per handler id.** While a run awaits, further dispatches to the same handler are dropped. This
   makes double-submit safe.
4. **User activation.** Every effect except `toast` requires a run started by a `userGesture` event and issued within 5 000 ms of it,
   similar to browser transient activation. Hosts re-check the flag. `appear` handlers therefore cannot follow, navigate, open or share.
5. **Viewer projection.** Expressions never see viewer ids, handles or names. They see only booleans, locale and appearance.
6. **`#text` is the only reserved non-component node type** (`props.value` = string). Renderers MUST support it.
7. **Toasts and other site-triggered host UI render in service UI** (anti-spoofing, design.md D-2.3).

## Consequences

- Authors get read-your-writes inside a handler and a single render per segment, with no torn UI.
- Long chains (`cart.add` then `checkout`) work inside the 5 s window. Anything slower needs a new tap.
- Language implementers must type `$result` and restrict `invoke` to handler contexts. Components must define event payloads.

## Alternatives considered

- *Fire-and-forget `invoke` with callbacks:* more syntax, and the same semantics.
- *Rolling back the whole handler across awaits:* impossible once a server effect has happened.
- *Representing text as a `Text` component prop:* breaks mixed inline content (`Text { "a" Link{…} "b" }`).
