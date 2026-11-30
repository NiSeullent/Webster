#!/usr/bin/env node
/**
 * Client coverage of the HTTP API (G8.4 / G8.8, docs/api/client-coverage.md).
 *
 * Every operationId of the contract (packages/sdk/src/generated/operations.ts, generated from docs/api/openapi.yaml)
 * must either have a caller in a client — the web app, the mobile app, the SDK (platform host, realtime client),
 * Studio core or the `wv` CLI — or be on the allow-list below: operations reached by URL (links, <img>, <meta>,
 * redirects), server-to-server (health probes, provider webhooks) or by the operating system (app-association
 * files). A caller is a quoted operationId string in the sources (`api.call('followUser', …)`, `useQuery('getMe')`).
 * Generated files, tests and build outputs are not callers.
 *
 *   node scripts/check-op-coverage.mjs                 exit 1 when an operation has neither a caller nor an entry
 *   node scripts/check-op-coverage.mjs --strict        also fail on PENDING entries (missing or already covered)
 *   node scripts/check-op-coverage.mjs --verbose       also print the callers of every operation
 *   node scripts/check-op-coverage.mjs --json          machine-readable report
 *   node scripts/check-op-coverage.mjs --require a,b   also exit 1 when any of the named operations has no caller
 *   node scripts/check-op-coverage.mjs --where op      print the files that call one operation
 *
 * ALLOWLIST and PENDING must stay in sync with docs/api/client-coverage.md: an entry not named there, or naming an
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

/**
 * Operations whose client caller is delivered by a sibling workstream of the final conformance stage (A10, ADR-0002:
 * each workstream is its own branch). While such a branch is not merged its operations are reported as pending and
 * do not fail the default check; once it is merged they have callers and are reported as "covered — remove the
 * PENDING entry". `--strict` (CI after the integration of every workstream) fails on both, so the list cannot rot.
 */
export const PENDING = {
  'W2 web/mobile settings, moderation console, commerce management': [
    'cancelAccountDeletion', 'getAccountDeletion', 'requestDataExport', 'listDataExports', 'getDataExport',
    'downloadDataExport', 'revokeOtherSessions', 'registerDevice', 'unregisterDevice', 'setMyAvatar', 'removeMyAvatar',
    'getAsset', 'updateAsset', 'deleteAsset', 'listReports', 'getReport', 'updateReport', 'resolveReport',
    'createModerationAction', 'listModerationActions', 'reverseModerationAction', 'grantRole', 'revokeRole',
    'listAuditLogs', 'deleteProduct', 'updateService', 'updateCollectionItem', 'createListingVersion',
    'listListingVersions', 'deleteListing', 'updateListingReview', 'deleteListingReview',
  ],
  'W3 web player and Studio': [
    'listBuilds', 'getBuild', 'listPublications', 'unpublishSite', 'deleteSite', 'renameSiteFile',
    'listStudioSitePages', 'getSiteStats', 'listFormSubmissions', 'markFormSubmissionRead', 'getAiSuggestion',
    'postFeedFeedback', 'recordStoryView',
  ],
};

/** Where client callers live. */
export const CALLER_ROOTS = ['apps/web/src', 'apps/mobile/src', 'packages/sdk/src', 'packages/cli/src', 'packages/studio-core/src'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', '.expo', 'coverage', 'generated', '__generated__', 'testing', 'tests', '__tests__']);
const EXT = /\.(ts|tsx|mts|js|mjs|jsx)$/;
const NOT_A_CALLER = /\.(test|spec|bench)\.[cm]?[tj]sx?$|\.generated\.ts$|\.gen\.ts$/;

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
    else if (EXT.test(name) && !NOT_A_CALLER.test(name)) out.push(p);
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

export function pendingOps() {
  const m = new Map();
  for (const [ws, ops] of Object.entries(PENDING)) for (const op of ops) m.set(op, ws);
  return m;
}

export function coverage({ strict = false } = {}) {
  const ops = operationIds();
  const files = CALLER_ROOTS.flatMap((r) => walk(join(root, r), []));
  const callers = Object.fromEntries(ops.map((o) => [o, []]));
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    const rel = relative(root, f);
    for (const m of text.matchAll(/['"`]([A-Za-z][A-Za-z0-9]{2,})['"`]/g)) {
      const list = callers[m[1]];
      if (Array.isArray(list) && !list.includes(rel)) list.push(rel);
    }
  }
  const pending = pendingOps();
  const doc = readFileSync(join(root, 'docs/api/client-coverage.md'), 'utf8');
  const problems = [];
  const notes = [];
  for (const op of ops) {
    if (callers[op].length > 0) {
      if (pending.has(op)) (strict ? problems : notes).push({ op, problem: `has a caller now: remove its PENDING entry (${pending.get(op)})` });
      continue;
    }
    if (op in ALLOWLIST) continue;
    if (pending.has(op)) (strict ? problems : notes).push({ op, problem: `pending: caller delivered by ${pending.get(op)}` });
    else problems.push({ op, problem: 'no client caller and no allow-list entry' });
  }
  for (const op of [...Object.keys(ALLOWLIST), ...pending.keys()]) {
    if (!ops.includes(op)) problems.push({ op, problem: 'listed in check-op-coverage.mjs but not an operation of the contract' });
    if (!doc.includes('`' + op + '`')) problems.push({ op, problem: 'listed in check-op-coverage.mjs but not named in docs/api/client-coverage.md' });
  }
  for (const op of Object.keys(ALLOWLIST)) if (pending.has(op)) problems.push({ op, problem: 'both allow-listed and pending' });
  const uncovered = ops.filter((o) => callers[o].length === 0);
  return { ops, callers, files: files.length, problems, notes, uncovered };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? (argv[i + 1] ?? '') : null;
  };
  const report = coverage({ strict: args.has('--strict') });
  const { ops, callers, files, problems, notes, uncovered } = report;
  const where = flag('--where');
  if (where !== null) {
    console.log(callers[where]?.length ? callers[where].join('\n') : `${where}: no caller`);
    process.exit(0);
  }
  const required = (flag('--require') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const op of required) {
    if (!callers[op]?.length) problems.push({ op, problem: '--require: no client caller' });
  }
  const called = ops.length - uncovered.length;
  if (args.has('--json')) {
    console.log(JSON.stringify({ total: ops.length, operations: ops.length, called, allowlisted: Object.keys(ALLOWLIST).length, pending: pendingOps().size, uncovered, problems, notes, callers }, null, 1));
  } else {
    if (args.has('--verbose')) for (const o of ops) console.log(`${o}: ${callers[o].length ? callers[o].join(', ') : `(allow-list) ${ALLOWLIST[o] ?? '—'}`}`);
    console.log(`operations ${ops.length}; with a client caller ${called}; allow-listed ${Object.keys(ALLOWLIST).length}; pending ${pendingOps().size}; scanned ${files} files in ${CALLER_ROOTS.join(', ')}`);
    const grouped = new Map();
    for (const n of notes) grouped.set(n.problem, [...(grouped.get(n.problem) ?? []), n.op]);
    for (const [problem, list] of grouped) console.log(`note (${list.length}) ${problem}: ${list.join(', ')}`);
    for (const p of problems) console.log(`MISSING ${p.op}: ${p.problem}`);
    if (problems.length) console.log(`${problems.length} problem(s): add a client caller, or an allow-list entry here and in docs/api/client-coverage.md`);
  }
  process.exit(problems.length ? 1 : 0);
}
