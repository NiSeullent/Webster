# WEBSTER server (`webster/server`)

Go 1.24 modular monolith: chi v5, pgx v5, go-redis v9 (Valkey), nats.go JetStream, minio-go v7, meilisearch-go,
kin-openapi. Contract: `docs/api/openapi.yaml` (embedded copy in `api/`), `docs/spec/server-modules.md`,
`docs/spec/data-model.md`, `docs/spec/realtime.md`. Decisions: ADR-0500…0504.

```
cmd/webster/        serve | worker | migrate up|status | seed | admin … | jobs run <name> | storage export|import | routes
api/                embedded openapi.yaml (go generate ./api after changing docs/api/openapi.yaml)
migrations/         NNNN_name.sql (embedded; ranges per agent: ADR-0002)
internal/
  platform/         config, db (+migration runner), httpx, bus, cache, ratelimit, idempotency, audit, storage, search,
                    scheduler, health, ids, clock, logx, reqctx, pdata, types
  kernel/           Module contract, Deps, typed registry, hooks (provisioners, exporters, erasers), seeding
  policy/           every access decision (relation source provided by social)
  adapters/         push (noop, log), payment (noop, log, fake)
  app/              assembly; registry.go = THE module list
  bootstrap/        remaining transitional defaults (dm.ShareTargets, notify.FollowerSource; ADR-0502)
  auth users media privacy moderation     Stage-A modules
  seed/ testkit/ archtest/                 demo data, test kit, boundary lint
```

## Running locally (agent namespace)

Infrastructure: `pnpm dev:infra` (brief §7). Agent `NN` uses database `webster_aNN`, Valkey DB `NN`,
`WEBSTER_NAMESPACE=aNN`, API port `180NN`:

```sh
createdb -h localhost -U webster webster_a05            # once
export WEBSTER_NAMESPACE=a05 WEBSTER_HTTP_ADDR=:18005 WEBSTER_PUBLIC_URL=http://localhost:18005 \
  WEBSTER_DATABASE_URL='postgres://webster:webster@localhost:5432/webster_a05?sslmode=disable' \
  WEBSTER_VALKEY_URL=redis://localhost:6379/5 WEBSTER_MEILI_KEY=webster-dev-master-key \
  WEBSTER_S3_ACCESS_KEY=webster WEBSTER_S3_SECRET_KEY=webster-secret \
  WEBSTER_ALLOWED_ORIGINS=http://localhost:13005
go run ./cmd/webster serve        # migrates automatically outside production; relay, consumers, scheduler in-process
go run ./cmd/webster seed         # docs/ops/seed.md
go run ./cmd/webster routes       # implemented vs 501 operations per module
curl localhost:18005/readyz
```

Unimplemented contract operations answer `501 {"error":{"code":"not_implemented","details":{"operation_id":…}}}`.
The contract is served at `/v1/openapi.yaml`.

## Testing

```sh
WEBSTER_NAMESPACE=a05 go test ./...      # needs the dev infrastructure; GOTOOLCHAIN=local if your Go is newer
go vet ./...
```

Integration tests use `internal/testkit` (ADR-0504):

```go
package social_test

func TestMain(m *testing.M) { testkit.Main(m) }   // fresh DB per test binary (template clone), dropped afterwards

func TestFollow(t *testing.T) {
	env := testkit.Start(t)                         // full app in-process, own NATS/Valkey/S3/Meili namespace
	// env := testkit.Start(t, testkit.Options{Workers: true})   // + outbox relay and all consumers
	a, b := env.NewUser(), env.NewUser()            // accounts + bearer clients (no HTTP, no rate limits)
	a.Post("/v1/users/"+b.ID+"/follow", nil).Expect(http.StatusOK)
	env.Client().Get("/v1/users/"+b.ID+"/followers").Expect(http.StatusOK)   // anonymous
	b.Get("/v1/…").ExpectError(http.StatusNotFound, "not_found")
	admin := env.Admin()                            // or env.Moderator(), env.NewUser(testkit.UserOptions{Privacy: …})
	_ = admin
	n := env.QueryInt(`SELECT count(*) FROM follows WHERE follower_id = $1`, a.ID)
	_ = n
}
```

- Every response through a `testkit.Client` is **validated against openapi.yaml** (status declared, body schema,
  error envelope); a violation fails the test. Use `.NoValidate()` only for deliberately malformed requests.
- Clients: `WithToken`, `WithCookie` + `WithCSRF()` (cookie auth needs `X-Webster-CSRF` + allowed Origin
  `http://app.test`), `WithIP(...)` (own rate-limit subject), `WithHeader`, `Upload(path, fields, name, bytes)`.
- Events: `env.RelayOnce()` publishes the outbox without workers; `env.CaptureEvents("webster.site.>")` records
  published events; `env.Eventually(cond, timeout, msg)` polls.
- Jobs: `env.App.Scheduler.RunJob(ctx, "name")`. Rate limits: `testkit.Options{Configure: func(c *config.Config){
  c.RateLimitScale = 1 }}` (default is 100× to avoid incidental limits).
- Fixtures for tables of modules not built yet: `env.Exec(sql, args...)`.
- Overrides: `WEBSTER_TEST_PG_URL`, `WEBSTER_TEST_VALKEY_URL`, `WEBSTER_TEST_NATS_URL`, `WEBSTER_TEST_MEILI_URL`,
  `WEBSTER_TEST_S3_ENDPOINT`, `WEBSTER_TEST_LOGS=1`. Leftover template DBs: `webster_<ns>_tpl_*` (kept for speed).

## How to add a module (Stage B)

1. **Package** `internal/<module>/` with `api.go` (exported interfaces + DTOs other modules may use) and
   `module.go`:

```go
package social

type Module struct{ d *kernel.Deps; users users.Reader }

func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d}
	kernel.Provide[Graph](d.Registry, "social", m)                 // your api.go interfaces
	kernel.Provide[policy.RelationSource](d.Registry, "social", m) // replaces the bootstrap default (ADR-0502)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "social", F: m.export})
	return m, nil
}
func (m *Module) Name() string { return "social" }
func (m *Module) Wire(d *kernel.Deps) (err error) {               // look up other modules here, not in New
	m.users, err = kernel.MustLookup[users.Reader](d.Registry)
	return err
}
func (m *Module) Routes(r *httpx.Router) {
	r.Handle("followUser", m.follow)                              // operationId only: path, method, auth, validation,
	r.Handle("unfollowUser", m.unfollow)                          // rate class and idempotency come from the contract
}
func (m *Module) Consumers() []bus.Consumer { return []bus.Consumer{{Durable: "social-x", Subjects: []string{"webster.user.deleted"}, Handler: m.onUserDeleted}} }
func (m *Module) Jobs() []scheduler.Job     { return nil }
```

2. **Register** one line in `internal/app/registry.go` inside your agent's fenced block (import + factory).
3. **Migrations** in your number range (`migrations/0030_social_x.sql` …), forward-only; add every new table to
   `tableOwner` in `internal/archtest`.
4. **Rules** (enforced by `internal/archtest`): import other modules only via their root package; SQL only on your
   own tables — everything else through interfaces (`kernel.MustLookup`). Access decisions only through
   `d.Policy` (`policy.Policy`); never compute visibility in handlers.
5. **Handlers**: `httpx.ViewerFrom(r)`, `httpx.Decode(r, &in)` (strict), `httpx.PathParam(r, "siteId")`
   (unescaped), `httpx.PageParams(r)` + `httpx.EncodeCursor/DecodeCursor(operationID, …)`, `types.NewPage(items, next)`,
   `httpx.JSON`, `httpx.WriteError(w, r, err)` with `httpx.Err*` constructors or `policy.Decision.Err()`.
   Per-op options: `httpx.WithBodyLimit`, `RequireIdempotencyKey`, `WithoutIdempotency`, `AllowSuspended`,
   `WithoutRateLimit`. Module-specific sub-limits: `d.Limiter.Check(ctx, "friend_request", viewer.UserID, false)`.
6. **Writes + events**: `d.DB.Tx(ctx, func(tx pgx.Tx) error { …; d.Bus.Enqueue(ctx, tx, "webster.social.followed",
   bus.UserActor(v.UserID), data); d.Audit.Record(ctx, tx, audit.Entry{…}) })`. Consumers make effects idempotent with
   `bus.Once(ctx, tx, durable, ev.ID, fn)`; return `bus.Retry(err, d)` / `bus.Permanent(err)`; long jobs call
   `bus.InProgress(ctx)`. Delayed work = a scheduler job that enqueues with `ids.Deterministic` event ids.
7. **Personal data**: register a `pdata.Exporter` (data export ZIP) and, if the FK cascade does not cover your data, a
   `pdata.Eraser` (idempotent; runs before `DELETE FROM users`). Replace a bootstrap eraser by using its name.
8. **Hooks**: per-user rows at registration → `d.Hooks.SetUserProvisioner("guestbook.user", fn)` (same name replaces
   the default); demo data → implement `kernel.Seeder`; report targets → `moderation.TargetRegistry.AddTargetResolver`;
   asset usage checks → `media.UsageRegistry.AddUsageChecker`; session revocation → provide `auth.SessionListener`.
9. **Tests**: `testkit` integration tests for every endpoint (status, error codes, auth, ownership, policy).

## Conventions

- Errors: `{"error":{"code","message","details"}}` with the canonical codes (server-modules.md §4); invisible = 404.
- JSON is snake_case; timestamps RFC 3339 UTC; ids `<prefix><ULID>` from `ids.New(ids.Site)`.
- Logs: `d.Logger("module")`; never log bodies, tokens or passwords. Request id and user id are added automatically.

## Publishing sites in tests (A07, `internal/sites/sitestest`)

Sites are published through the **real** API and the real sandboxed compiler — never by inserting rows. Build the
compiler first: `pnpm turbo run build --filter=@webster/cli` (builds the workspace packages it bundles, then writes
`packages/cli/dist/wv.mjs` and `dist/wv.sources.json`; found automatically upwards from the test's working directory,
or set `WEBSTER_WV_CLI`). The sandbox needs `node` ≥ 22 and preferably `prlimit` (ADR-0651). Templates, stdlib and
themes are compiled into wv.mjs, so a stale bundle would publish old output: every test binary that imports
`sitestest` (or calls `testkit.RequireCLI()`) and the compile sandbox tests fail fast, before any test runs, when
wv.mjs is missing or older than a source file of `packages/cli` or of any workspace package it depends on
(`compile.CheckCLI`; files merely touched — same SHA-256 as recorded in `wv.sources.json` — do not count).
`WEBSTER_TEST_SKIP_SANDBOX=1` disables the check together with the sandbox tests.

```go
import "webster/server/internal/sites/sitestest"

func TestMain(m *testing.M) { testkit.Main(m) }

func TestFeedShowsPublishedSite(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	// create → put files → save version → publish {confirm: true} → sandboxed release compile
	siteID, buildID := sitestest.Publish(t, env, owner, map[string]string{"main.wview": src},
		sitestest.Options{Visibility: "public"})                 // Kind/Title default to the source's site { }
	p := sitestest.PublishSample(t, env, owner, "business")   // ready-made: profile, portfolio, business, story
	_ = p.Pages[0]["id"]                                        // pag_… of the first page; also p.VersionID, p.BuildID
	env.Client().Post("/v1/sites/"+p.SiteID+"/forms/contact/submissions",
		map[string]any{"build_id": p.BuildID, "fields": map[string]any{"name": "x"}}).Expect(201)
	_, _ = siteID, buildID
}
```

- Lower-level steps: `sitestest.CreateSite`, `PutFiles`, `SaveVersion`, `PublishVersion` (fails the test with the
  compiler diagnostics on 422), `Sample(name)` (a copy of the files), `SampleNames()`.
- Samples (no `asset()`, so no uploads needed): `profile` (3 pages, `about` hidden), `portfolio` (main.wview +
  cards.wcomp, tags), `business` (forms `contact`, `newsletter`; 3 pages), `story` (kind story, 3 pages).
- Importing `sitestest` registers `application/vnd.webster.wvb` with the contract validator, so tests can call
  `downloadPreviewBundle` / `getSiteBundle` and keep response validation.
- Change visibility afterwards with `owner.Patch("/v1/studio/sites/"+id, map[string]any{"visibility": "followers"})`.
- Other modules read sites through `kernel.MustLookup[sites.Reader]` (`Get`, `Ref`, `Pages`, `PageByID`, `HasForm`,
  `ListPublishedByOwner`, …) and builds through `compile.Reader` (`Get`, `Manifest`, `OpenBundle`, `BundleURL`).
  Stories publish with `sites.Publisher.Publish(ctx, tx, viewer, siteID, versionID, opts)` inside their transaction.
- Set `WEBSTER_TEST_SKIP_SANDBOX=1` only where node is unavailable (it skips the compile package's sandbox tests).
