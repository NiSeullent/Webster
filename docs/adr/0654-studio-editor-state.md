# ADR-0654: Webster Studio editor state (`@webster/studio-core`) and the web Studio

- Status: Accepted
- Date: 2026-11-29
- Owner: A07b
- Related: Master Order Art. 5, ADR-0109 (comment-preserving printer), ADR-0403 (render keys), ADR-0653 (AI Mode),
  viewport.md §6 (Preview mode), runtime.md §7.4

## Decision

1. **One project, one AST.** `Studio` (framework-free, `subscribe/getState` for `useSyncExternalStore`) holds every
   file as `{source, ast, parseDiagnostics}`. Code Mode replaces text (`setSource`, re-parse, the selection is
   remapped to the node at the same position); Visual Mode and the Simple flow run @webster/wview-lang AST edits
   (`edit`) whose printed canonical source becomes the text (ids of untouched nodes survive, so selections stay);
   AI Mode applies reviewed full-file patches (`applyPatch`). The invariant `print(ast) == print(parse(source))` is
   tested after every kind of change.
2. **Transactions** record before/after snapshots (text + AST) of the touched files; undo/redo works across modes
   and files. Consecutive Code Mode typing in one file within 800 ms coalesces into one step. CodeMirror's own
   history is not used: Mod-Z in the editor is the Studio undo.
3. **Server baseline and autosave.** `saved[path] = {revision, source}`; dirty = differs from the baseline (new and
   locally deleted files included). `Autosaver` debounces (1.2 s) `putSiteFile` with `base_revision` (0 = must not
   exist) and `deleteSiteFile` with the known revision. A 409 `revision_conflict` blocks autosave for that file and
   shows a banner: "Keep mine" rebases onto the server revision and overwrites; "Use theirs" loads the server text
   as an undoable transaction. `flush()` runs before versions, publish and on unload.
4. **Draft recovery**: `DraftKeeper` mirrors unsaved work into localStorage (`webster:studio:draft:<siteId>`) and
   removes it when everything is saved; on load a draft that differs from the server copy is offered (Recover /
   Discard). Deleted projects are restorable from "Recently deleted" (restoreSite); versions can be compared (line
   diff) and restored (restoreVersion → the new working copy is applied as one undoable transaction).
5. **Simple flow** fields are leading comments in the template source — `// @field <group>.<key> "<Label>"
   [multiline] [prop=<name>]` — on an element (its text, or a string prop) or a `site { }` member. Groups: `intro`
   (소개글), `composition` (구성글), `component` (템플릿 구성요소글). Comments survive printing, so fields keep working
   after Visual/Code edits; a wrapped element is followed through single-child wrappers; a field whose value became
   an expression is shown read-only. Creating a site = `createSite` (starter `blank`) + `putSiteFile main.wview`
   with the generated source (base revision of the starter). Five templates: profile, portfolio, business, story,
   page — each compiles without warnings (tested).
6. **Preview** compiles in a Web Worker (`@webster/studio-core/worker`, explicit `startLanguageWorker()` call so
   bundlers keep it) with spans, 250 ms after the last change; the same worker serves completion, hover, signature
   help, definition, references, rename, symbols and format to CodeMirror. The WIR runs in `createRuntime({ wir })`
   and renders with @webster/renderer-web inside `<WebsterCanvas>` → `<ViewportHost mode="preview">` (device frames
   phone/tablet/desktop scaled to fit; site id stable so rebuilds keep the page; the last good build stays visible
   under an error overlay). The PlatformHost is `createApiPlatformHost` in preview mode (simulated actions shown as
   "Simulated: …").
7. **Click-to-select**: the clicked element's `data-wv-key` identity path is resolved against the WIR page tree
   (ADR-0403 composition: `s<i>`, `?b`/`?e` branches, `k:`/`x` loop prefixes, `.` component/slot boundaries,
   `slot:` system slots; component internals resolve to the instance) to a node with a source span, then to the AST
   element (`nodeAtPosition`). Tested against every rendered node of real runtime commits. Highlighting runs the
   same mapping in reverse over the DOM.
8. **Route** `/studio/[siteId]` lives in its own route group `(studio)` (full screen, no service shell);
   `/studio` (list, Simple creation, recently deleted) stays in the shell.
9. **Mobile** shares studio-core: Studio list, Simple creation, the Simple editor with autosave and undo/redo, a
   server-compiled preview (compileSite → downloadPreviewBundle → runtime + renderer-native in the native viewport
   host, preview mode) and publishing behind an explicit confirmation alert. Visual/Code/AI editors are web-only.

## Consequences

- Any number of editors can be built on the same state (web, mobile, tests) with identical semantics.
- Simple fields are data in the source: no hidden metadata file can drift from the code.
