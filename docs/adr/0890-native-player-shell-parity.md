# ADR 0890 — Native player shell parity: anchors, prefetch constraints, device integrations (A10 W5)

- Status: Accepted
- Date: 2026-11-29

## Context

The React Native player lagged behind the web one: nested scrollers and the Slider never reached the viewport (a
nested scroll at the page's bottom edge could page), OS font scaling was ignored (`textScale` hard-coded to 1),
there was no anchor-based scroll restoration and no persistent store, the next site slid in as a blank card, every
decoded site stayed in memory, story views were never recorded and the feed action bar had no state.

## Decisions

1. **One gesture API per mounted page.** `@webster/viewport/native` provides `useViewportGesture()` per page
   surface: `setCapture` (V-7.2; also marks the current touch gesture consumed, so the release order of the
   component and the page does not matter), `markNestedScroll` (V-7.4) and `reportAnchor(key, top, height)`.
   `@webster/renderer-native` reports through new `WebsterPage` props (`onGestureCapture`, `onNestedScroll`,
   `onAnchorLayout`); the app wires them in `SitePlayer`'s `PageView`. Vertical nested scrollers report consumption
   only when their clamped offset changed during a drag, so a new gesture at the nested edge still pages; horizontal
   scrollers (Scroll, Tabs strip, Gallery) capture while dragging.
2. **Native scroll anchors are the top-level Sections** (RenderNode key paths, the same keys the web binding reads
   from `data-wv-key`). React Native has no synchronous layout query, so anchors are what components report from
   `onLayout`; nested layouts would need offsets relative to their parents. Within a Section the offset is kept
   (V-9.2), which preserves the reading position across reflows to within one section. `measure` returns the
   innermost anchor intersecting the top; restore (V-9.5) and width changes (V-9.6) align it until the viewer
   touches the page.
3. **Under `dataSaver` or `lowMemory` the next site is not prefetched at all** (no getPublicSite, no bundle, no
   runtime) and is requested when the viewer moves to it; the loading card then stands in. This is stricter than
   V-10.6 (bundle only under data saver) because on native "prefetch" instantiates a runtime, which is the expensive
   part on constrained devices. Without constraints the resolved next site's page 0 is the incoming surface
   (V-10.4).
4. **Data saver is an app preference** (`webster:player:dataSaver` in AsyncStorage, More menu): React Native has no
   OS data-saver signal without an extra native module. `lowMemory` follows AppState `memoryWarning` and lasts two
   minutes after the last warning; the session cache (8, prev/cur/next pinned, snapshots on eviction) shrinks to the
   pinned set meanwhile.
5. **Scroll positions persist in AsyncStorage** under `wv:scroll:*` behind a synchronous write-through map
   (`StorageLike`), hydrated before the viewport mounts; entries older than 24 h are deleted at start-up.
6. Hardware keyboard paging on native stays deferred (no core RN key events on both platforms).

## Consequences

`ViewportGestureApi`, `NativeRenderCtx` and `WebsterPage` gain members (additive). The mobile app depends on
`expo-haptics` and `@react-native-async-storage/async-storage` at the Expo SDK 58 bundled versions (Expo Go works).
Device behaviour (scroll physics, Dynamic Type, haptics, memory warnings) is covered by unit tests against React
Native stubs only; no simulator is available in this container.
