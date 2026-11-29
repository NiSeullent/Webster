# ADR 0704 — App structure for Stage-B feature agents

- Status: Accepted
- Date: 2026-11-29
- Owner: A08a

## Decision

Web (`apps/web/src`):

- `app/(app)/<route>/page.tsx` — thin server components (metadata + params) that render one screen component.
- `features/<feature>/…Screen.tsx` — client screens; data through `useApiQuery` / `useCursorList` / `useMutation`
  (`lib/api/hooks.ts`) and rendered through `<QueryState>` (loading skeleton, 501 → "Coming soon", 401 → sign-in,
  404 → not found, error + retry, empty state).
- `ui/` — the service UI kit (only `--wui-*` tokens). `shell/` — shell, navigation (`shell/nav.ts` is the single list of
  primary/secondary destinations), `PageHeader`/`Screen`.
- `player/` — `SitePlayerSlot` (A08b replaces its body), `useWebPlatformHost` (+ `HostDialogs`).
- Public share routes live outside the shell group: `app/s`, `app/st`, `app/h` (vanity), `app/c`, `app/l`, `app/embed`.

Mobile (`apps/mobile/src`): `app/` (expo-router; `(tabs)`, `(auth)`, stack screens, deep-link routes), `features/`,
`ui/` (RN service kit on the same tokens), `lib/` (bearer SDK, session, hooks, deep links), `player/`.

Feature screens are already wired to the real endpoints; Stage-B agents extend those files rather than adding parallel
ones, and add new destinations to `shell/nav.ts`.
