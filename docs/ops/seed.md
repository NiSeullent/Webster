# Demo data (`webster seed`)

`webster seed` creates the accounts below (idempotent: existing handles are reused, passwords are not reset) and then
runs every module's `kernel.Seeder` (Agent 09 adds sample sites this way). **Never seed a production installation.**

All accounts use the password **`webster-demo-2026`** unless `WEBSTER_SEED_PASSWORD` is set.

| Handle | Email | Role | Notes |
|---|---|---|---|
| `webster_admin` | admin@webster.local | admin | |
| `webster_mod` | moderator@webster.local | moderator | |
| `jiwoo.kim` | jiwoo@demo.webster.local | — | product designer; most connected demo user |
| `minseo.park` | minseo@demo.webster.local | — | |
| `hana.lee` | hana@demo.webster.local | — | café owner (business demo, A09) |
| `juno.choi` | juno@demo.webster.local | — | |
| `sora.jung` | sora@demo.webster.local | — | `profile_visibility=friends`, `who_can_dm=friends` |
| `taeyang.kang` | taeyang@demo.webster.local | — | |
| `yuna.han` | yuna@demo.webster.local | — | `who_can_comment=followers` |
| `dohyun.yoon` | dohyun@demo.webster.local | — | `followers_list_visibility=private` |

Social graph: follows jiwoo⇄minseo, jiwoo⇄hana, juno→jiwoo, sora⇄jiwoo, taeyang⇄yuna, dohyun→hana, minseo→yuna,
juno→taeyang, hana→dohyun, yuna→jiwoo; friendships jiwoo–minseo, jiwoo–hana, jiwoo–sora, taeyang–yuna, hana–dohyun.
Profile counters are recomputed from the rows.

**Sample sites (A09, `server/internal/business` seeder).** The projects of `/samples` are published (public) through the
real API and the sandboxed compiler — the server needs `WEBSTER_WV_CLI` (built `packages/cli/dist/wv.mjs`):

| Owner | Sample | Site slug | Business rows |
|---|---|---|---|
| `jiwoo.kim` | personal (profile) | `jiwoo` | — |
| `juno.choi` | company (Hanbit Robotics, `@webster/templates/company`) | `hanbit-robotics` | business “Hanbit Robotics” |
| `yuna.han` | creator (`@webster/templates/creator`) | `yuna` | “YUNA Merch”, 3 products (orders on) |
| `taeyang.kang` | story (kind story) | `first-10k` | — |
| `dohyun.yoon` | shop (`@webster/templates/shop`) | `yoon-ceramics` | “Yoon Ceramics”, 4 products (orders on) |
| `hana.lee` | restaurant (`@webster/templates/cafe`) | `hanas-kitchen` | “Hana's Kitchen”, 2 services (bookings on) |

The real product and service ids are synced into the sites' catalog blocks before publishing. Two marketplace listings
are published (jiwoo.kim's design “Sage & Clay design”, free; dohyun.yoon's component “Maker's note block”, ₩3,000), and,
when a payment provider is configured, jiwoo.kim places one order at Yoon Ceramics and one booking request at Hana's
Kitchen so the dashboards are not empty.

```sh
# development (agent namespace a04)
cd server && WEBSTER_NAMESPACE=a04 WEBSTER_DATABASE_URL=… go run ./cmd/webster seed
# compose
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm server seed
```

Adding seed data from a module: implement `Seed(ctx, *kernel.SeedContext) error` on the module; `sc.User("jiwoo.kim")`
returns the seeded account (id, handle, email). Seeders must be idempotent.
