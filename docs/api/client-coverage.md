# Client coverage of the HTTP API

Master Order Art. 11 ("버튼은 실제 기능과 연결되어야 한다 / API는 실제 데이터베이스와 연결되어야 한다") read from the other
side: every operation of [`openapi.yaml`](openapi.yaml) is either used by a client — the web app (`apps/web/src`), the
mobile app (`apps/mobile/src`), the SDK (`packages/sdk/src`: platform host, realtime client, uploads), Studio core
(`packages/studio-core/src`) or the `wv` CLI (`packages/cli/src`) — or is listed here as an operation that no client
UI calls by design.

**Check:** `node scripts/check-op-coverage.mjs --strict` (CI, `node` job). It reads every operationId of
`packages/sdk/src/generated/operations.ts`, searches the five client trees for a quoted operationId
(`api.call('followUser', …)`; generated files, tests and build outputs do not count), and exits 1 on any operation
that has no caller and is neither allow-listed nor pending below; an entry that is not documented here, or that
names no operation, fails too. `--strict` also fails on every pending entry (still uncovered, or covered and due for
removal). `--verbose` prints the callers of every operation, `--json` a machine-readable report, `--where <op>` the
files that call one operation, `--require a,b` additionally requires callers for the named operations.

## Reached without a client call (allow-list)

| Operation | Path | Reached by |
|---|---|---|
| `healthz` | `GET /healthz` | s2s — liveness probe (`deploy/Dockerfile.server` HEALTHCHECK, compose, Kubernetes, monitoring; docs/ops/monitoring.md). |
| `readyz` | `GET /readyz` | s2s — readiness probe of load balancers and monitoring (Postgres, NATS, Valkey, Meilisearch, S3 states). |
| `paymentWebhook` | `POST /v1/payments/webhooks/{provider}` | s2s — the payment provider (adapter `WEBSTER_PAYMENT_PROVIDER`), HMAC-verified. Never a client. |
| `openRealtime` | `GET /v1/ws` (WebSocket upgrade) | URL — opened by the SDK realtime client (`packages/sdk/src/realtime.ts`) as a WebSocket; there is no request/response call to match. |
| `getAppleAppSiteAssociation` | `GET /.well-known/apple-app-site-association` | OS — fetched by iOS to verify Universal Links (`WEBSTER_IOS_APP_IDS`). |
| `getAssetLinks` | `GET /.well-known/assetlinks.json` | OS — fetched by Android to verify App Links (`WEBSTER_ANDROID_PACKAGE`, `WEBSTER_ANDROID_CERT_SHA256`). |
| `getOpenGraphImage` | `GET /v1/og/image` | URL — the `og:image` / `twitter:image` of share pages, fetched by link-preview crawlers and DM link cards. |
| `getAssetContent` | `GET /v1/media/{assetId}/content` | URL — every asset URL handed to clients (`<img>`, `<video>`, `@font-face`, renderer `host.assetUrl`) redirects through it; clients never call it as an operation. |

## Administration (staff only)

The moderation and administration operations are reached by staff, not by end users:

| Operation | Path |
|---|---|
| `listReports`, `getReport`, `updateReport`, `resolveReport` | `/v1/admin/reports…` |
| `createModerationAction`, `listModerationActions`, `reverseModerationAction` | `/v1/admin/actions…` |
| `grantRole`, `revokeRole` | `/v1/admin/users/{userId}/roles/{role}` |
| `listAuditLogs` | `/v1/admin/audit-logs` |

Their client is the web admin console at **`/admin`** (`apps/web/src/app/(app)/admin`, moderator/admin roles only;
the API enforces the roles — `CanAdmin`, ADR-0821 — whatever the UI shows). The console came with the W2
workstream of the final conformance stage (merged). Operators also have the `webster admin` CLI (`create-admin`, `grant-role`, `suspend`,
`unsuspend`, `set-password`, `reindex`; docs/ops/incident-response.md), which calls the modules in-process rather
than over HTTP. End users reach `createReport` and `listMyReports` from the report sheet and `/reports`.

## Status

After the final integration of the A10 workstreams W1–W5 (ADR-0002 branches), the contract has **239 operations**:
**231** have a client caller and the **8** above are allow-listed; nothing is pending (`PENDING` in the script is
empty and CI runs `--strict`). The W2 branch brought the account/data screens, the `/admin` console and commerce
management; W3 the Studio management sheet, story views, Not interested and AI re-validation (`revalidateAiSuggestion`,
the 239th operation); W4/W5 the mobile counterparts.

The operations that no workstream had a client for got one on the W1 branch:

| Operation | Client |
|---|---|
| `getProduct` | web `/products/<id>` (`features/commerce/DetailScreens.tsx`), linked from cart and order lines |
| `getService` | web `/services/<id>` (booking sheet), linked from the bookings list |
| `getPayment` | web `/payments/<id>`: status of a payment the provider has not settled yet (checkout with status `pending` lands there; re-read every 2 s) |
| `getCart` | web cart: re-read after a failed checkout (stock or prices changed meanwhile) |
| `getRelationship` | web profile actions: the buttons re-read the relationship after every action |
| `listSitePages` | `wv pages [dir] [--site <id>]`: the published page index with public URLs (owner sees moderated pages marked) |

Tests: `apps/web/tests/a05/client-coverage.spec.ts` (e2e suite `a05`) waits for each web request;
`packages/cli/test/cli.test.ts` "pages (listSitePages)".

Verified against the merged tree: with W2 (`worktree-wf_b812c803-28f-11`), W3 (`…-28f-12`), W5 (`…-28f-14`) and W4
(`a10-w4-mobile-social`) merged onto this branch, every pending operation has a caller and the default check exits 0;
`--strict` then lists only the 45 PENDING entries as due for removal. **After those merges:** delete `PENDING` and
switch the CI step to `--strict`. Run the check after every OpenAPI change: a new operation needs a caller or an
entry here.
