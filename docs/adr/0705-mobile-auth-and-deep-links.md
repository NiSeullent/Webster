# ADR 0705 — Mobile: bearer session in the keystore, deep links

- Status: Accepted
- Date: 2026-11-29
- Owner: A08a

## Decision

1. The app signs in with `login` / `register` (`client_kind: ios|android`) and stores `AuthResult.token` with
   `expo-secure-store` (`AFTER_FIRST_UNLOCK`). The SDK runs in bearer mode (CSRF-exempt, ADR-0304). On start the
   stored token is checked with `getMe`; a 401 anywhere signs out locally; offline keeps the session.
2. Navigation: expo-router `Stack.Protected` guards the tabs (Home, Feed, Explore, Studio, Profile) and stack screens
   (Notifications, Messages, Settings) behind the session, and the auth screens behind its absence. Share routes are
   public.
3. Deep links: scheme `webster://`; iOS `associatedDomains: applinks:<WEBSTER_LINK_HOST>`; Android one `VIEW` intent
   filter with `autoVerify: true` for `https://<host>` and path prefixes `/s/`, `/st/`, `/@`, `/c/`. The API serves
   the association files; the web app proxies them same-origin. `+native-intent` maps `/@<handle>` to `/h/<handle>`
   (resolved through `resolveSite` → `getUserByHandle`); `/s/<siteId>[/<pageSlug>]` and `/st/<storyId>` open the
   Standalone Mode slot.
4. Realtime on mobile uses the same SDK client with `bearerTransport: 'header'` and a React Native WebSocket factory
   (wired by A06 in Stage B).

## Consequences

Device/simulator runs are not possible in this container; verification is `tsc --noEmit`, `expo export` for Android and
iOS (Hermes bytecode bundles), `expo config` assertions and unit tests of the deep-link mapping.
