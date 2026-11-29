# ADR-0835: Sites cannot navigate the host app outside the content surfaces

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (Stage C, area S3)
- Refines: runtime.md R-7.5 (internal URLs are routed in-app), ADR-0706 (API PlatformHost)

## Context

`createApiPlatformHost().openUrl` routed **every** URL on a WEBSTER origin in-app without the interstitial:
`open "webster:/settings/account"`, `webster:/studio/<site>`, `webster:/messages/new?…`, `webster:/login?next=…`,
`webster:/cart`, `webster:/l?u=…` (the link shim) or `https://<origin>/api/…` navigated the viewer's web or mobile app
there after one tap on a site button. R-7.5 names only `/s/…`, `/st/…`, `/@…` as in-app routes; nothing allowed site
code to drive the viewer into account, Studio, messaging or auth flows from Feed or Standalone Mode.

## Decision

`inAppTarget(url)` (packages/sdk/src/platform-host.ts) is the single decision for WEBSTER URLs: sites, stories and
profiles (`routeWebsterPath`) plus an allow-list of public content pages — `/feed`, `/explore[/tags|categories/x]`,
`/h/<handle>[/<slug>]`, `/u/<usr_id>/(followers|following|friends|guestbook)`, `/b/<id>`, `/marketplace/<id>`,
`/c/<code>`. Query strings survive only on `/feed` and `/explore`. Any other WEBSTER URL is `blocked` (never the
external interstitial, which would mislabel it as leaving WEBSTER). Web and mobile use the same host, so both apps
are covered; the SDK test lists the refused routes.

## Consequences

- A site can still link to everything a viewer would browse to from content; links to service pages must be
  opened by the viewer through the app's own navigation.
- New public content routes must be added to the allow-list.
