# ADR-0829: Outbound fetches only through platform/safehttp (SSRF)

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (S2)
- Related: Master Order Art. 9, backlog item 20

## Context

An audit of the server (Stage C) found **no** fetch of a user-chosen URL: there is no media import by URL, no OG
unfurl / link preview, no outbound webhook; payment and push adapters only receive webhooks or log. The only outbound
HTTP client is the AI provider (`internal/ai/anthropic.go`), whose base URL is operator configuration
(`WEBSTER_AI_BASE_URL`). So there is nothing exploitable today — but nothing stopped the next feature from adding
`http.Get(userURL)`.

## Decision

1. `internal/platform/safehttp` is the only way to fetch a URL a user (or user content) chose:
   - http/https only, ports 80/443 by default, no userinfo, no backslashes, no legacy numeric host forms
     (`0x7f000001`, `2130706433`, `127.1`);
   - every resolved address must be public: loopback, RFC 1918, CGNAT, link-local incl. `169.254.169.254`, `fe80::/10`,
     `fc00::/7`, multicast, unspecified, reserved/benchmark/documentation ranges and IPv4 embedded in IPv6 (mapped,
     NAT64, 6to4, Teredo) are refused; a mixed DNS answer is refused as a whole;
   - DNS rebinding: the dialer connects to the address it vetted (no second resolution) and a socket `Control` hook
     re-checks the connected address;
   - redirects are limited (3) and every hop is re-validated; environment proxies are ignored;
   - `ReadLimited` bounds response bodies.
2. `internal/archtest.TestOutboundConnectionsOnlyThroughSafehttp` fails the build when any non-test file outside the
   allow-list (safehttp itself, the AI provider, testkit) uses `http.Get/Post/Head/PostForm`, `http.NewRequest*`,
   `http.Client`, `http.Transport`, `http.DefaultClient/DefaultTransport`, `net.Dial*`/`net.Dialer` or
   `websocket.Dial`. Adding an entry needs an ADR.
3. Operator-configured infrastructure clients (pgx, go-redis, NATS, minio, Meilisearch, AI provider) are trusted
   configuration and stay as they are.

## Consequences

Future link previews, media import by URL or user webhooks get SSRF protection by construction. Tests:
`safehttp` (address table, URL checks, loopback, rebinding via a resolver returning 127.0.0.1, mixed answers, redirect
to an internal address by IP and by name, size limit) and the archtest rule.
