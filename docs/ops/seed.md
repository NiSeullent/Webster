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

```sh
# development (agent namespace a04)
cd server && WEBSTER_NAMESPACE=a04 WEBSTER_DATABASE_URL=… go run ./cmd/webster seed
# compose
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm server seed
```

Adding seed data from a module: implement `Seed(ctx, *kernel.SeedContext) error` on the module; `sc.User("jiwoo.kim")`
returns the seeded account (id, handle, email). Seeders must be idempotent.
