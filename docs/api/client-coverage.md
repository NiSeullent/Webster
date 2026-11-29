# Client coverage of the HTTP API

Master Order Art. 11 ("버튼은 실제 기능과 연결되어야 한다 / API는 실제 데이터베이스와 연결되어야 한다") read from the other
side: every operation of [`openapi.yaml`](openapi.yaml) is either used by a client — the web app (`apps/web/src`), the
mobile app (`apps/mobile/src`), the SDK (`packages/sdk/src`: platform host, realtime client, uploads), Studio core
(`packages/studio-core/src`) or the `wv` CLI (`packages/cli/src`) — or is listed here as an operation that no client
UI calls by design.

**Check:** `node scripts/check-op-coverage.mjs` (CI, `node` job). It reads every operationId of
`packages/sdk/src/generated/operations.ts`, searches the five client trees for a quoted operationId
(`api.call('followUser', …)`; generated files, tests and build outputs do not count), and exits 1 on any operation
that has no caller and is neither allow-listed nor pending below; an entry that is not documented here, or that
names no operation, fails too. `--strict` also fails on every pending entry (still uncovered, or covered and due for
removal). `--verbose` prints the callers of every operation, `--json` a machine-readable report, `--where <op>` the
files that call one operation, `--require a,b` additionally requires callers for the named operations (the interface
of the W2 branch's version of this script is a subset of this one: on merging W2, keep this file).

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
the API enforces the roles — `CanAdmin`, ADR-0821 — whatever the UI shows). The console is delivered by the W2
workstream branch of the final conformance stage: until W2 is merged, `/admin` does not exist and these operations
are listed as pending below. Operators also have the `webster admin` CLI (`create-admin`, `grant-role`, `suspend`,
`unsuspend`, `set-password`, `reindex`; docs/ops/incident-response.md), which calls the modules in-process rather
than over HTTP. End users reach `createReport` and `listMyReports` from the report sheet and `/reports`.

## Status

The final conformance stage (A10) runs as parallel workstream branches (ADR-0002). This branch (W1, platform and
operations) covers 238 operations: 185 have a client caller, the 8 above are allow-listed, and 45 are **pending** —
their caller is on a sibling branch that is not merged here. `PENDING` in `scripts/check-op-coverage.mjs` names the
workstream for each:

| Workstream | Pending operations (caller on that branch) |
|---|---|
| W2 — web/mobile settings, moderation console, commerce management | `cancelAccountDeletion`, `getAccountDeletion`, `requestDataExport`, `listDataExports`, `getDataExport`, `downloadDataExport`, `revokeOtherSessions`, `registerDevice`, `unregisterDevice`, `setMyAvatar`, `removeMyAvatar`, `getAsset`, `updateAsset`, `deleteAsset`, `listReports`, `getReport`, `updateReport`, `resolveReport`, `createModerationAction`, `listModerationActions`, `reverseModerationAction`, `grantRole`, `revokeRole`, `listAuditLogs`, `deleteProduct`, `updateService`, `updateCollectionItem`, `createListingVersion`, `listListingVersions`, `deleteListing`, `updateListingReview`, `deleteListingReview` |
| W3 — web player and Studio | `listBuilds`, `getBuild`, `listPublications`, `unpublishSite`, `deleteSite`, `renameSiteFile`, `listStudioSitePages`, `getSiteStats`, `listFormSubmissions`, `markFormSubmissionRead`, `getAiSuggestion`, `postFeedFeedback`, `recordStoryView` |

The operations that no workstream had a client for got one on this branch:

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
