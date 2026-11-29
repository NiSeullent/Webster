# ADR 0727 — Mobile site player and deep links

- Status: Accepted
- Date: 2026-11-29
- Owner: A08b

## Decisions

1. The Expo app uses the same packages as the web player: `@webster/runtime` (pure JS bundle verification — the WIR
   codec has its own SHA-256 and UTF-8, so Hermes needs no WebCrypto/TextDecoder), `@webster/renderer-native`
   (`nativeSupportsComponent`), `@webster/viewport/native` and `@webster/design/site` (`computeCanvas` from the
   measured stage). One `SiteSession` per site with its own `createApiPlatformHost` (bearer auth through the SDK).
2. Standalone screens `s/[siteId]`, `s/[siteId]/[pageSlug]` and `st/[storyId]` (Universal Links / App Links /
   `webster://`, mapped by `mapIncomingPath`) mount `StandalonePlayer`; native apps push no navigation entries per
   page (V-6.8). "Open in WEBSTER feed" routes to the Feed tab with `?start=`.
3. The Feed tab mounts `FeedPlayer` (same resolution model as the web feed: serialised, engine-aligned, back stack,
   suspended background runtimes; getFeed with the 501 fallback) with a 56 px site bar (Follow, Like, Share, Save).
4. Share: an in-app sheet (`ShareSheetProvider`) with the native `Share` API ("Share via…", short link channel
   `native`), Copy link (expo-clipboard, short link channel `link`) and a QR code (getShareQr SVG through
   react-native-svg `SvgXml`); without the provider the host falls back to `Share.share`.
5. Metro resolves a single React / React Native copy for the workspace packages (checked in the exported source map:
   react@19.3.0 and react-native@0.88.1 only).

## Not verifiable here

No simulator/emulator or device: the player is type-checked and bundled with `expo export` for Android and iOS,
but its runtime behaviour on Hermes (gestures, haptics, VoiceOver/TalkBack) and Universal Link / App Link verification
against a real domain cannot run in this container. The association files are unit-tested against `app.config.ts`.
