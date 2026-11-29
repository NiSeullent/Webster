/**
 * End-to-end tests of the built, self-contained binary (dist/wv.mjs): every test spawns `node wv.mjs …` from a
 * temporary directory outside the workspace, so nothing resolves from node_modules at runtime.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync, strToU8 } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalStringify } from '@webster/wir';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const built = join(pkg, 'dist', 'wv.mjs');
let work: string;
let wv: string;

interface Run {
  code: number | null;
  out: string;
  err: string;
}

function run(args: string[], opts: { input?: string; cwd?: string } = {}): Run {
  const r = spawnSync(process.execPath, [wv, ...args], {
    cwd: opts.cwd ?? work,
    input: opts.input ?? '',
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function json<T = Record<string, unknown>>(r: Run): T {
  return JSON.parse(r.out) as T;
}

const SITE_ID = 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4';
const BUILD_ID = 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5';

const OK_SRC = `webster 1.0

import design Ocean from "@webster/design/themes/ocean"

site {
  title: "Test"
  kind: page
  design: Ocean
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { "Hello" }
    Form(id: "signup", submitLabel: "Go") { TextField(label: "Name", name: "name") }
  }
}

page about "About" (hidden: true) {
  Section { Text { "About" } }
}
`;

const BAD_SRC = `webster 1.0

site {
  title: "Bad"
  kind: page
}

page home "Home" {
  Section(fill: viewport) {
    Avatar(src: "https://example.com/a.png")
  }
}
`;

beforeAll(() => {
  if (!existsSync(built)) throw new Error('dist/wv.mjs missing: run `pnpm --filter @webster/cli build` first');
  work = mkdtempSync(join(tmpdir(), 'wv-cli-'));
  mkdirSync(join(work, 'bin'));
  wv = join(work, 'bin', 'wv.mjs');
  copyFileSync(built, wv);
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('usage and exit codes', () => {
  it('prints the version (text and JSON)', () => {
    const r = run(['version']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^wv 1\.0\.0 \(@webster\/wview-lang/);
    const j = json<{ cli: string; compiler: { name: string; version: string }; wir: string }>(run(['version', '--json']));
    expect(j.compiler.name).toBe('@webster/wview-lang');
    expect(j.wir).toBe('1.0');
  });

  it('exits 2 on usage errors', () => {
    expect(run([]).code).toBe(2);
    expect(run(['frobnicate']).code).toBe(2);
    expect(run(['check', '--nope']).code).toBe(2);
    expect(run(['check', 'does-not-exist']).code).toBe(2);
    expect(run(['bundle']).code).toBe(2);
    expect(run(['bundle', 'verify']).code).toBe(2);
    expect(run(['explain', 'WV9999']).code).toBe(2);
    expect(run(['compile', '--stdin-json', '--json'], { input: '{"files":{}}' }).code).toBe(2); // --out missing
    const r = run(['compile', '--stdin-json', '--json', '--out', 'x.wvb'], { input: '{"files": 1}' });
    expect(r.code).toBe(2);
    expect(r.err).toContain('files must be an object');
    expect(run(['compile', '--stdin-json', '--out', 'x.wvb'], { input: 'not json' }).code).toBe(2);
    expect(run(['compile', '--stdin-json', '--out', 'x.wvb'], { input: '{"files":{},"evil":1}' }).code).toBe(2);
    expect(run(['help']).code).toBe(0);
  });

  it('explains diagnostic codes', () => {
    const r = run(['explain', 'wv4101']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('WV4101');
    const j = json<{ code: string; severity: string }>(run(['explain', 'WV4101', '--json']));
    expect(j).toMatchObject({ code: 'WV4101', severity: 'error' });
    expect(run(['explain', '--list']).out.split('\n').length).toBeGreaterThan(100);
  });
});

describe('init / check / compile / bundle', () => {
  it('every starter template initialises, checks, compiles and is canonically formatted', () => {
    const names = run(['init', '--list']).out.trim().split('\n');
    expect(names).toEqual(['blank', 'business', 'cafe', 'company', 'creator', 'gallery', 'invitation', 'linkinbio', 'personal', 'portfolio', 'profile', 'service', 'shop', 'story', 'storybook']);
    for (const n of names) {
      const dir = join(work, 'tpl-' + n);
      const i = run(['init', dir, '--template', n]);
      expect(i.code, i.err).toBe(0);
      expect(run(['check', dir]).code).toBe(0);
      expect(run(['fmt', '--check', dir]).code).toBe(0);
      const c = json<{ ok: boolean; manifest: { pages: unknown[] } }>(run(['compile', dir, '--json']));
      expect(c.ok).toBe(true);
      expect(c.manifest.pages.length).toBeGreaterThan(0);
      expect(existsSync(join(dir, 'dist', 'site.wvb'))).toBe(true);
    }
    // Starters that use images get them written next to main.wview (ADR-0846).
    for (const [n, p] of [['gallery', 'shots/moonbean.jpg'], ['personal', 'me.jpg'], ['linkinbio', 'me.jpg']] as const) {
      const img = readFileSync(join(work, 'tpl-' + n, ...p.split('/')));
      expect(img.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), `${n}/${p}`).toBe(true);
    }
    expect(run(['init', join(work, 'tpl-blank')]).code).toBe(2); // not empty
    expect(run(['init', join(work, 'x'), '--template', 'nope']).code).toBe(2);
  }, 60_000);

  it('compile --json follows the ADR-0650 contract', () => {
    const dir = join(work, 'ok');
    mkdirSync(dir);
    writeFileSync(join(dir, 'main.wview'), OK_SRC);
    const out = join(work, 'ok.wvb');
    const r = run(['compile', dir, '--json', '--out', out, '--site-id', SITE_ID, '--build-id', BUILD_ID]);
    expect(r.code, r.err).toBe(0);
    expect(r.out.endsWith('\n')).toBe(true);
    expect(r.out.trim().split('\n')).toHaveLength(1);
    const j = json<Record<string, any>>(r);
    expect(Object.keys(j).sort()).toEqual(['bundle', 'compiler', 'diagnostics', 'entry', 'manifest', 'ok', 'stats']);
    expect(j.ok).toBe(true);
    expect(j.entry).toBe('main.wview');
    expect(Object.keys(j.stats).sort()).toEqual(
      ['assetCount', 'bundleBytes', 'componentCount', 'cpuMs', 'durationMs', 'fileCount', 'nodeCount', 'pageCount', 'peakRssBytes', 'sourceBytes', 'wirBytes'].sort(),
    );
    for (const [k, v] of Object.entries(j.stats)) {
      expect(typeof v, k).toBe('number');
      expect(v as number, k).toBeGreaterThanOrEqual(0);
    }
    expect(j.stats.pageCount).toBe(2);
    const bytes = readFileSync(out);
    expect(j.bundle).toEqual({ path: out, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), contentHash: j.manifest.contentHash });
    expect(j.manifest.siteId).toBe(SITE_ID);
    expect(j.manifest.buildId).toBe(BUILD_ID);
    expect(j.manifest.forms).toEqual(['signup']);
    expect(j.manifest.pages).toEqual([
      { id: 'home', title: 'Home' },
      { id: 'about', title: 'About' },
    ]);

    const v = run(['bundle', 'verify', out, '--json', '--content-hash', j.manifest.contentHash, '--site-id', SITE_ID]);
    expect(v.code).toBe(0);
    expect(json<{ ok: boolean }>(v).ok).toBe(true);
    expect(run(['bundle', 'verify', out, '--content-hash', '0'.repeat(64)]).code).toBe(1);

    const ins = json<{ pages: unknown[]; manifest: { forms: string[] } }>(run(['bundle', 'inspect', out, '--json']));
    expect(ins.pages).toEqual([
      { id: 'home', title: 'Home', slug: 'home', hidden: false },
      { id: 'about', title: 'About', slug: 'about', hidden: true },
    ]);
    const human = run(['bundle', 'inspect', out]);
    expect(human.code).toBe(0);
    expect(human.out).toContain('forms       signup');
  });

  it('reports diagnostics with source excerpts and exit code 1', () => {
    const dir = join(work, 'bad');
    mkdirSync(dir);
    writeFileSync(join(dir, 'main.wview'), BAD_SRC);
    const r = run(['check', dir, '--no-color']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/error\[WV4101\]/);
    expect(r.err).toContain(`--> ${dir}/main.wview:10:`);
    expect(r.err).toContain('Avatar(src:');
    expect(r.err).toMatch(/\|\s+\^+/);
    const c = run(['compile', dir, '--json']);
    expect(c.code).toBe(1);
    const j = json<{ ok: boolean; diagnostics: { code: string; severity: string; file: string; range: unknown }[]; bundle?: unknown; manifest?: unknown }>(c);
    expect(j.ok).toBe(false);
    expect(j.bundle).toBeUndefined();
    expect(j.manifest).toBeUndefined();
    expect(j.diagnostics.some((d) => d.code === 'WV4101' && d.severity === 'error' && d.file === 'main.wview')).toBe(true);
    expect(existsSync(join(dir, 'dist'))).toBe(false);
    const cj = json<{ ok: boolean; projects: { diagnostics: unknown[] }[] }>(run(['check', dir, '--json']));
    expect(cj.ok).toBe(false);
    expect(cj.projects[0]!.diagnostics.length).toBeGreaterThan(0);
  });

  it('exits 3 when the bundle cannot be written', () => {
    const dir = join(work, 'ok');
    const blocker = join(work, 'a-file');
    writeFileSync(blocker, 'x');
    const r = run(['compile', dir, '--json', '--out', join(blocker, 'sub', 'x.wvb')]);
    expect(r.code).toBe(3);
    const j = json<{ ok: boolean; diagnostics: { code: string }[] }>(r);
    expect(j.ok).toBe(false);
    expect(j.diagnostics.map((d) => d.code)).toContain('WV0001');
  });
});

describe('compile --stdin-json (server sandbox mode)', () => {
  const input = { files: { 'main.wview': OK_SRC, 'unused.wcomp': 'webster 1.0\n' }, siteId: SITE_ID, buildId: BUILD_ID };

  it('compiles deterministically from stdin without reading files', () => {
    const a = run(['compile', '--stdin-json', '--json', '--out', 'a.wvb'], { input: JSON.stringify(input) });
    const b = run(['compile', '--stdin-json', '--json', '--out', 'b.wvb'], { input: JSON.stringify(input) });
    expect(a.code, a.err).toBe(0);
    expect(b.code).toBe(0);
    expect(readFileSync(join(work, 'a.wvb')).equals(readFileSync(join(work, 'b.wvb')))).toBe(true);
    expect(json<{ manifest: { siteId: string } }>(a).manifest.siteId).toBe(SITE_ID);
  });

  it('enforces asset bindings when given', () => {
    const src = OK_SRC.replace('Heading(level: 1) { "Hello" }', 'Heading(level: 1) { "Hello" }\n    Image(src: asset("pic.png"), alt: "x")');
    const withAssets = { files: { 'main.wview': src }, assets: {} };
    const r = run(['compile', '--stdin-json', '--json', '--out', 'c.wvb'], { input: JSON.stringify(withAssets) });
    expect(r.code).toBe(1);
    expect(json<{ diagnostics: { code: string }[] }>(r).diagnostics.map((d) => d.code)).toContain('WV4303');
    const bound = { files: { 'main.wview': src }, assets: { 'pic.png': { id: 'ast_01J9Z8Q4N6V7W8X9Y0Z1A2B3C6', mime: 'image/png', bytes: 10, sha256: 'a'.repeat(64), width: 4, height: 4 } } };
    const ok = run(['compile', '--stdin-json', '--json', '--out', 'd.wvb'], { input: JSON.stringify(bound) });
    expect(ok.code, ok.out).toBe(0);
    expect(json<{ manifest: { assets: { id: string }[] } }>(ok).manifest.assets.map((a) => a.id)).toEqual(['ast_01J9Z8Q4N6V7W8X9Y0Z1A2B3C6']);
  });

  it('turns limit violations into WV5xxx errors (exit 1)', () => {
    const huge = 'webster 1.0\n' + '// x\n'.repeat(120_000);
    const r = run(['compile', '--stdin-json', '--json', '--out', 'e.wvb'], { input: JSON.stringify({ files: { 'main.wview': huge } }) });
    expect(r.code).toBe(1);
    expect(json<{ diagnostics: { code: string }[] }>(r).diagnostics.map((d) => d.code)).toContain('WV5001');
    let deep = 'Section { '.repeat(80) + '}'.repeat(80);
    deep = `webster 1.0\nsite { title: "D"\n kind: page }\npage home "Home" { ${deep} }\n`;
    const d = run(['compile', '--stdin-json', '--json', '--out', 'f.wvb'], { input: JSON.stringify({ files: { 'main.wview': deep } }) });
    expect(d.code).toBe(1);
    expect(json<{ diagnostics: { code: string }[] }>(d).diagnostics.some((x) => x.code.startsWith('WV5'))).toBe(true);
  });
});

describe('bundle verify rejects tampered bundles', () => {
  function tamper(fn: (env: any) => any, raw?: (json: string) => string): string {
    const src = readFileSync(join(work, 'ok.wvb'));
    const text = new TextDecoder().decode(gunzipSync(new Uint8Array(src)));
    const env = JSON.parse(text);
    const next = raw ? raw(canonicalStringify(fn(env))) : canonicalStringify(fn(env));
    const p = join(work, `t-${Math.random().toString(36).slice(2)}.wvb`);
    writeFileSync(p, gzipSync(strToU8(next)));
    return p;
  }
  const code = (p: string): string => json<{ error?: { code: string } }>(run(['bundle', 'verify', p, '--json'])).error?.code ?? 'ok';

  it('detects each failure class', () => {
    expect(code(tamper((e) => e))).toBe('ok');
    expect(code(tamper((e) => e, (j) => j.replace('{', '{ ')))).toBe('not_canonical');
    expect(code(tamper((e) => ({ ...e, manifest: { ...e.manifest, contentHash: 'f'.repeat(64) } })))).toBe('hash_mismatch');
    expect(code(tamper((e) => ({ ...e, manifest: { ...e.manifest, forms: [] } })))).toBe('manifest_mismatch');
    expect(code(tamper((e) => ({ ...e, version: 2 })))).toBe('unsupported_version');
    const junk = join(work, 'junk.wvb');
    writeFileSync(junk, 'not gzip at all, really not');
    expect(code(junk)).toBe('bad_gzip');
    const bomb = join(work, 'bomb.wvb');
    writeFileSync(bomb, gzipSync(new Uint8Array(17 * 1024 * 1024)));
    expect(code(bomb)).toBe('too_large_uncompressed');
    expect(run(['bundle', 'verify', junk]).code).toBe(1);
  });
});

describe('fmt', () => {
  it('checks, writes and prints', () => {
    const dir = join(work, 'fmt');
    mkdirSync(dir);
    const f = join(dir, 'main.wview');
    writeFileSync(f, 'webster 1.0\nsite {   title: "A"\n kind: page }\npage home "Home" {   Section(fill: viewport) { Text { "x" } } }\n');
    expect(run(['fmt', '--check', dir]).code).toBe(1);
    const printed = run(['fmt', f]);
    expect(printed.code).toBe(0);
    expect(readFileSync(f, 'utf8')).not.toBe(printed.out);
    expect(run(['fmt', '--write', dir]).code).toBe(0);
    expect(readFileSync(f, 'utf8')).toBe(printed.out);
    expect(run(['fmt', '--check', dir]).code).toBe(0);
    const s = run(['fmt', '--stdin'], { input: 'webster 1.0\nsite {   title: "A"\n kind: page }\n' });
    expect(s.code).toBe(0);
    expect(s.out).toContain('site {');
    const bad = run(['fmt', '--stdin', '--no-color'], { input: 'webster 1.0\npage {{{' });
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/error\[WV[12]\d{3}\]/);
    expect(run(['fmt', '--check', '--write']).code).toBe(2);
  });

  it('allows the lowercase design name of the stdlib base module only (G1.2.7a)', () => {
    const base = readFileSync(join(pkg, '..', 'wview-lang', 'stdlib', 'base.wdesign'), 'utf8');
    const stdlib = join(work, 'fmt-base', 'packages', 'wview-lang', 'stdlib');
    mkdirSync(stdlib, { recursive: true });
    writeFileSync(join(stdlib, 'base.wdesign'), base);
    const ok = run(['fmt', '--check', join(stdlib, 'base.wdesign')]);
    expect(ok.err).not.toMatch(/WV2001/);
    expect(ok.code).toBe(0); // the shipped base module is in canonical form
    // The same source anywhere else is an ordinary design: lowercase names stay WV2001.
    const other = join(work, 'fmt-base', 'mine');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'base.wdesign'), base);
    const bad = run(['fmt', '--check', '--no-color', join(other, 'base.wdesign')]);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/error\[WV2001\]/);
  });
});

describe('self-contained build', () => {
  it('needs nothing but node: no import of workspace packages remains', () => {
    const text = readFileSync(built, 'utf8');
    expect(text.startsWith('#!/usr/bin/env node')).toBe(true);
    // JavaScript module imports only (Webster source text inside templates also says `import design … from "@webster/…"`).
    expect(text).not.toMatch(/^import\s[^\n]*from\s+["'](@webster\/|fflate)[^"'\n]*["'];/m);
    expect(text).not.toMatch(/\bimport\(\s*["'](@webster\/|fflate)/);
    expect(text).not.toMatch(/\brequire\(\s*["'](@webster\/|fflate)/);
    expect(readdirSync(join(work, 'bin'))).toEqual(['wv.mjs']);
  });
});

describe('pages (listSitePages)', () => {
  /** Runs wv asynchronously: the stub API below lives in this process, so spawnSync would block it. */
  function runAsync(args: string[], env: Record<string, string>): Promise<Run> {
    return new Promise((done) => {
      const c = spawn(process.execPath, [wv, ...args], { cwd: work, env: { PATH: process.env.PATH ?? '', ...env } });
      let out = '';
      let err = '';
      c.stdout.on('data', (d: Buffer) => (out += d.toString()));
      c.stderr.on('data', (d: Buffer) => (err += d.toString()));
      c.on('close', (code) => done({ code, out, err }));
    });
  }

  it('prints the published page index of a site, with the token of `wv login` for that server', async () => {
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    const server = createServer((req, res) => {
      seen.push({ url: req.url ?? '', auth: req.headers.authorization });
      if (req.method === 'GET' && req.url === `/v1/sites/${SITE_ID}/pages`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          items: [
            { id: 'pg_2', key: 'about', slug: 'about', title: 'About', position: 1, hidden: false, url: `http://x/s/${SITE_ID}/about`, moderated: true },
            { id: 'pg_1', key: 'home', slug: 'home', title: 'Home', position: 0, hidden: false, url: `http://x/s/${SITE_ID}/home` },
          ],
        }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'not_found', message: 'Not found.', details: {} } }));
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cfg = mkdtempSync(join(tmpdir(), 'wv-cfg-'));
    writeFileSync(join(cfg, 'credentials.json'), JSON.stringify({ server: origin, token: 'wst_test', user: { id: 'usr_1', handle: 'me' }, savedAt: '' }));
    try {
      const text = await runAsync(['pages', '--site', SITE_ID, '--server', origin], { WV_CONFIG_DIR: cfg });
      expect(text.err).toBe('');
      expect(text.code).toBe(0);
      expect(text.out.split('\n')[0]).toMatch(/^home\s+Home\s+http:\/\/x\/s\/.+\/home$/);
      expect(text.out).toMatch(/about\s+About .*\(removed by moderation\)/);
      expect(seen[0]).toEqual({ url: `/v1/sites/${SITE_ID}/pages`, auth: 'Bearer wst_test' });

      const j = await runAsync(['pages', '--site', SITE_ID, '--server', origin, '--json'], { WV_CONFIG_DIR: cfg });
      expect(j.code).toBe(0);
      expect(json<{ ok: boolean; pages: Array<{ slug: string }> }>(j).pages.map((x) => x.slug)).toEqual(['home', 'about']);

      const missing = await runAsync(['pages', '--site', 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C9', '--server', origin], { WV_CONFIG_DIR: cfg });
      expect(missing.code).toBe(1);
      expect(missing.err).toMatch(/wv pages: 404 not_found/);

      const noSite = await runAsync(['pages', '--server', origin], { WV_CONFIG_DIR: cfg });
      expect(noSite.code).toBe(2);
    } finally {
      server.close();
      rmSync(cfg, { recursive: true, force: true });
    }
  });
});
