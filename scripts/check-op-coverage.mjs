#!/usr/bin/env node
/**
 * Client coverage of the HTTP API (G8.4 / G8.8, docs/api/client-coverage.md).
 *
 * Every operationId of the contract (packages/sdk/src/generated/operations.ts, generated from docs/api/openapi.yaml)
 * must either have a caller in a client — the web app, the mobile app, the SDK (platform host, realtime client) or
 * the `wv` CLI — or be on the allow-list below: operations reached by URL (links, <img>, <meta>, redirects),
 * server-to-server (health probes, provider webhooks) or by the operating system (app-association files). A caller
 * is a quoted operationId string in the sources (`api.call('followUser', …)`, `useQuery('getMe')`, …).
 *
 *   node scripts/check-op-coverage.mjs            exit 1 when an operation has neither a caller nor an entry
 *   node scripts/check-op-coverage.mjs --verbose  also print the callers of every operation
 *   node scripts/check-op-coverage.mjs --json     machine-readable report
 *
 * The allow-list must stay in sync with docs/api/client-coverage.md: an entry not named there, or naming an
 * operation that does not exist, fails the check too.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Operations with no client caller by design (reason shown in the report; documented in client-coverage.md). */
export const ALLOWLIST = {
  healthz: 's2s: liveness probe of the container orchestrator / compose healthcheck',
  readyz: 's2s: readiness probe (load balancer, monitoring)',
  paymentWebhook: 's2s: called by the payment provider',
  openRealtime: 'URL: WebSocket upgrade of /v1/ws opened by the SDK realtime client (no operation call)',
  getAppleAppSiteAssociation: 'OS: fetched by iOS for Universal Links',
  getAssetLinks: 'OS: fetched by Android for App Links',
  getOpenGraphImage: 'URL: og:image of share pages, fetched by link-preview crawlers',
  getAssetContent: 'URL: asset URLs (img/video src, CSS) redirect through it',
};

/** Where client callers live. */
const CALLER_ROOTS = ['apps/web/src', 'apps/mobile/src', 'packages/sdk/src', 'packages/cli/src'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', 'generated', '.expo', 'coverage']);
const EXT = /\.(ts|tsx|mts|js|mjs|jsx)$/;

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (EXT.test(name) && !/\.(test|spec)\.[tj]sx?$/.test(name)) out.push(p);
  }
  return out;
}

export function operationIds() {
  const src = readFileSync(join(root, 'packages/sdk/src/generated/operations.ts'), 'utf8');
  const block = src.slice(src.indexOf('export const OPERATIONS = {'));
  const ids = [...block.matchAll(/^ {2}([A-Za-z][A-Za-z0-9]*): \{"operationId":"([A-Za-z0-9]+)"/gm)].map((m) => m[2]);
  if (ids.length === 0) throw new Error('no operations found in packages/sdk/src/generated/operations.ts');
  return ids;
}

export function coverage() {
  const ops = operationIds();
  const files = CALLER_ROOTS.flatMap((r) => walk(join(root, r), []));
  const texts = files.map((f) => [relative(root, f), readFileSync(f, 'utf8')]);
  const callers = {};
  for (const op of ops) {
    const re = new RegExp(`['"\`]${op}['"\`]`);
    callers[op] = texts.filter(([, t]) => re.test(t)).map(([f]) => f);
  }
  const doc = readFileSync(join(root, 'docs/api/client-coverage.md'), 'utf8');
  const problems = [];
  for (const op of ops) {
    if (callers[op].length === 0 && !(op in ALLOWLIST)) problems.push({ op, problem: 'no client caller and no allow-list entry' });
  }
  for (const op of Object.keys(ALLOWLIST)) {
    if (!ops.includes(op)) problems.push({ op, problem: 'allow-listed but not an operation of the contract' });
    if (!doc.includes('`' + op + '`')) problems.push({ op, problem: 'allow-listed but not documented in docs/api/client-coverage.md' });
  }
  return { ops, callers, files: files.length, problems };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const { ops, callers, files, problems } = coverage();
  const called = ops.filter((o) => callers[o].length > 0).length;
  if (args.has('--json')) {
    console.log(JSON.stringify({ operations: ops.length, called, allowlisted: Object.keys(ALLOWLIST).length, problems, callers }, null, 1));
  } else {
    if (args.has('--verbose')) for (const o of ops) console.log(`${o}: ${callers[o].length ? callers[o].join(', ') : `(allow-list) ${ALLOWLIST[o] ?? '—'}`}`);
    console.log(`operations ${ops.length}; with a client caller ${called}; allow-listed ${Object.keys(ALLOWLIST).length}; scanned ${files} files in ${CALLER_ROOTS.join(', ')}`);
    for (const p of problems) console.log(`MISSING ${p.op}: ${p.problem}`);
    if (problems.length) console.log(`${problems.length} problem(s): add a client caller, or an allow-list entry here and in docs/api/client-coverage.md`);
  }
  process.exit(problems.length ? 1 : 0);
}
