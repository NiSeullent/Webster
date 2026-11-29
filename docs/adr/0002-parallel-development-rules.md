# ADR 0002 — Parallel development rules (Master Order Art. 10)

- Status: Accepted
- Date: 2026-11-29

## Stages

| Stage | Agents (parallel, one git worktree/branch each) |
|---|---|
| A — foundations | A01 language/compiler, A02 runtime/renderers, A03 design/viewport, A04 backend core/infra, A08a SDK + web/mobile app shells |
| B — features | A05 SNS/feed/explore/stories/engage, A06 DM/realtime/notify/guestbook, A07 Studio/CLI/LSP/sites+compile, A08b player/share/deep links/standalone, A09 business/marketplace/templates/samples |
| C — quality | A10 integration, E2E, security, a11y, performance; integrator fix loops |

After each stage the integrator merges all branches into `main`, resolves conflicts and runs the full regression
(`pnpm build && pnpm test`, `cd server && go test ./...`, conformance, E2E when available).

## Rules for every agent

1. Read first: `docs/spec/00-brief.md`, `docs/adr/0001-contract-baseline.md`, then the specs for your area.
2. Work only in your git worktree (your initial working directory). Never touch `/home/user` main checkout if it
   is not your worktree. Commit early and often on your branch; leave `git status` clean at the end. Do not push,
   do not rebase/merge other branches.
3. Only modify paths you own (listed in your assignment). Shared contracts (`packages/wir`, `packages/components`,
   `docs/spec/*`, `docs/api/openapi.yaml`, existing `server/migrations/*.sql`) are frozen: if you need a change,
   make the **minimal** additive change, list it explicitly in your report and in `docs/status/<agent>.md` under
   "Contract changes". Prefer extending over modifying.
4. New SQL migrations use your reserved number range: A04 0015–0029, A05 0030–0039, A06 0040–0049,
   A07 0050–0059, A08 0060–0069, A09 0070–0079, A10 0080–0089. Format `NNNN_short_name.sql`, forward-only.
5. Shared infrastructure on localhost (see brief §7). Agent `NN` uses: database `webster_aNN` (and
   `webster_aNN_*` for test databases), Valkey DB index `NN`, `WEBSTER_NAMESPACE=aNN`, S3 bucket `webster-aNN`,
   API port `18000+NN`, web port `13000+NN`, any other port `19000+NN*10+k`. Kill processes you start before
   finishing.
6. `pnpm install` at your worktree root is allowed (shared store). Pin dependency versions that exist; prefer few,
   well-known dependencies. Never add a BaaS dependency.
7. Done means: builds, type-checks, tests pass, and the feature works against real services. No static mocks
   presented as features. Buttons must call real logic. If something cannot be verified in this container
   (e.g. iOS device), say so precisely.
8. Write `docs/status/<agent>.md`: scope, what is implemented, how to run, test commands + results, known gaps,
   contract changes, notes for integrators.
9. Record significant technical decisions as ADRs in your range: A01 0100–0199 (shared with language contract),
   A02 0400–0449, A03 0450–0499, A04 0500–0549, A05 0550–0599, A06 0600–0649, A07 0650–0699, A08 0700–0749,
   A09 0750–0799, A10 0800–0849.
