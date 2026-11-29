# ADR 0403 — RenderNode tree conventions the key table leaves open

- Status: Accepted
- Date: 2026-11-29
- Owner: A02
- Spec: runtime.md §4.2, R-5.4, R-9.4

## Decision

1. **Root.** `RenderCommit.root` is `{ type: "Stack", key: <pageId>, props: { width: "fill" } }`; identity paths start
   below it (`s0`, `s1/s0`, …).
2. **Key composition.** A block's static node `i` is `s<i>` (an `el`/`use` with an explicit `key` expression outside a
   `for` uses `k:<json>`). `if` branch `n` / `else` at position `i` and `for` iteration keys (`k:<json>` / `x<index>`)
   act as *prefixes*: a single `el`/`text`/`use` body node takes the prefix itself (`s1?0`, `k:"wave"`), otherwise
   nodes are `prefix.s<j>` (`s1?e.s0`, `k:"a".s1`). Component roots are `<call-site key>.<inner key>`. Slot fills are
   keyed under the outlet's position: `<outlet key>.<fill key>` (`k:"a".s1.s0`). System-component slot fills are
   `<slot>:s<j>` with `slot` set. Duplicates get `#2`, `#3` (WR4001).
3. **`$site.pageIndex/pageCount`** are the rendered page's position in the linear (non-hidden) order and the linear
   page count, so a preloaded neighbour page shows its own index; hidden pages use the host's `pageIndex`.
4. **Error boundaries** are represented as `{ type: "EmptyState", props: { title, boundary: true }, a11y: { role:
   "status" } }` at the failing child's key (or as the only child of the root for the 20 000-node cap). Renderers draw
   them in neutral service style with the previous height of that key (web) or the canvas height.
5. **Failed instances** render a commit whose root is such a boundary node with the localized "This site can't be
   shown" (or "Update WEBSTER" for WR5006).
6. Handler ids are `<pageId>|<identity path>|<event>`; diagnostics carry the identity path as `nodeKey`.
