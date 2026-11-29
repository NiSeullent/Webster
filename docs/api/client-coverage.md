# Client coverage of the HTTP API

Master Order Art. 11 ("버튼은 실제 기능과 연결되어야 한다 / API는 실제 데이터베이스와 연결되어야 한다") read from the other
side: every operation of [`openapi.yaml`](openapi.yaml) is either used by a client — the web app (`apps/web/src`), the
mobile app (`apps/mobile/src`), the SDK (`packages/sdk/src`: platform host, realtime client, uploads) or the `wv`
CLI (`packages/cli/src`) — or is listed here as an operation that no client UI calls by design.

**Check:** `node scripts/check-op-coverage.mjs` (CI, `node` job). It reads every operationId of
`packages/sdk/src/generated/operations.ts`, searches the four client trees for a quoted operationId
(`api.call('followUser', …)`), and fails on any operation that has no caller and is not allow-listed below; an
allow-list entry that is not documented here, or that names no operation, fails too. `--verbose` prints the callers
of every operation, `--json` a machine-readable report.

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
the API enforces the roles — `CanAdmin`, ADR-0821 — whatever the UI shows), delivered with the final conformance
workstreams. Operators also have the `webster admin` CLI (`create-admin`, `grant-role`, `suspend`, `unsuspend`,
`set-password`, `reindex`; docs/ops/incident-response.md), which calls the modules in-process rather than over HTTP.
End users reach `createReport` and `listMyReports` from the report sheet and `/reports`.

## Status

At the time the check was added (branch of the final conformance workstream W1, before the client workstreams were
merged) 238 operations existed, 179 had a client caller, the 8 above were allow-listed, and 51 still lacked a
caller — mostly account and data (`getAccountDeletion`, `cancelAccountDeletion`, `requestDataExport`,
`listDataExports`, `getDataExport`, `downloadDataExport`, `revokeOtherSessions`, `registerDevice`,
`unregisterDevice`, `setMyAvatar`, `removeMyAvatar`), the admin operations above, and Studio/commerce detail screens
(`listBuilds`, `getBuild`, `listPublications`, `unpublishSite`, `deleteSite`, `renameSiteFile`, `listStudioSitePages`,
`getSiteStats`, `listFormSubmissions`, `markFormSubmissionRead`, `getAiSuggestion`, `getAsset`, `updateAsset`,
`deleteAsset`, `getCart`, `getPayment`, `getProduct`, `deleteProduct`, `getService`, `updateService`,
`updateCollectionItem`, `createListingVersion`, `listListingVersions`, `deleteListing`, `updateListingReview`,
`deleteListingReview`, `getRelationship`, `listSitePages`, `postFeedFeedback`, `recordStoryView`). The web and mobile
workstreams of the same stage add those callers; after all of them are merged the check exits 0. Run it after every
OpenAPI change: a new operation needs a caller or an entry here.
