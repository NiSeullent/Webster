/**
 * `wv preview`, `wv lsp`, `wv login` / `wv publish`: run the built binary (dist/wv.mjs + dist/preview-client.js)
 * from a temporary directory. Remote commands talk to the OpenAPI-validating SDK stub server (every request and
 * response is checked against docs/api/openapi.yaml); the real-server walk-through is documented in A07b.md.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MessageReader, MessageWriter, type Message } from '@webster/lsp';
import { fixtures, startStubServer, type StubServer } from '@webster/sdk/testing';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
let work: string;
let wv: string;
let configDir: string;

const SITE = `webster 1.0

site {
  title: "Preview me"
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { "Hello preview" }
  }
}
`;

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? '', WV_CONFIG_DIR: configDir, ...extra };
}

function run(args: string[], input = ''): { code: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [wv, ...args], { cwd: work, input, encoding: 'utf8', env: env() });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Asynchronous variant: the stub server runs in this process, so a synchronous spawn would deadlock. */
function runAsync(args: string[], input = ''): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [wv, ...args], { cwd: work, env: env() });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('close', (code) => resolve({ code, out, err }));
    p.stdin.end(input);
  });
}

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'wv-ext-'));
  wv = join(work, 'wv.mjs');
  copyFileSync(join(pkg, 'dist', 'wv.mjs'), wv);
  copyFileSync(join(pkg, 'dist', 'preview-client.js'), join(work, 'preview-client.js'));
  configDir = join(work, 'config');
  mkdirSync(join(work, 'site'));
  writeFileSync(join(work, 'site', 'main.wview'), SITE);
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------------------

describe('sandbox compatibility', () => {
  it('wv.mjs still loads and compiles under the sandbox flags (--jitless: no WebAssembly, so no node:http/fetch at load)', () => {
    const r = spawnSync(process.execPath, ['--jitless', '--disallow-code-generation-from-strings', wv, 'compile', '--stdin-json', '--json', '--out', join(work, 'jitless.wvb')], {
      cwd: work,
      input: JSON.stringify({ files: { 'main.wview': SITE } }),
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '' },
    });
    expect(r.stderr).not.toContain('WebAssembly');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).ok).toBe(true);
  });
});

function startPreview(dir: string): Promise<{ proc: ChildProcess; url: string }> {
  const proc = spawn(process.execPath, [wv, 'preview', dir, '--port', '0'], { cwd: work, env: env() });
  return new Promise((resolve, reject) => {
    let out = '';
    const t = setTimeout(() => reject(new Error(`no URL: ${out}`)), 15_000);
    proc.stdout!.on('data', (d: Buffer) => {
      out += d.toString();
      const m = /(http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
      if (m) {
        clearTimeout(t);
        resolve({ proc, url: m[1]! });
      }
    });
    proc.on('exit', (c) => reject(new Error(`preview exited ${c}: ${out}`)));
  });
}

describe('wv preview', () => {
  it('serves the page, the client bundle, the compiled build and project assets (never outside the project)', async () => {
    writeFileSync(join(work, 'site', 'photo.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    writeFileSync(join(work, 'secret.png'), 'nope');
    const { proc, url } = await startPreview(join(work, 'site'));
    try {
      const page = await fetch(url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('<script type="module" src="/preview-client.js">');
      const js = await fetch(url + 'preview-client.js');
      expect(js.headers.get('content-type')).toContain('javascript');
      expect((await js.text()).length).toBeGreaterThan(100_000);
      const b = (await (await fetch(url + 'api/build')).json()) as { ok: boolean; wir: { pages: { id: string }[] }; version: number };
      expect(b.ok).toBe(true);
      expect(b.wir.pages.map((p) => p.id)).toEqual(['home']);
      expect((await fetch(url + 'assets/photo.png')).status).toBe(200);
      expect((await fetch(url + 'assets/..%2Fsecret.png')).status).toBe(404);
      expect((await fetch(url + 'assets/main.wview')).status).toBe(404);
      expect((await fetch(url + 'api/build', { method: 'POST' })).status).toBe(405);
    } finally {
      proc.kill('SIGTERM');
    }
  }, 30_000);

  it('renders the site in a real browser and live-reloads on change, showing compile errors', async () => {
    const dir = join(work, 'live');
    mkdirSync(dir);
    writeFileSync(join(dir, 'main.wview'), SITE);
    const { proc, url } = await startPreview(dir);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      // PW_CHROMIUM (CI sets it after `playwright install`); this container's pre-installed browser otherwise.
      browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' });
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(url);
      await page.getByRole('heading', { name: 'Hello preview' }).waitFor({ timeout: 15_000 });
      writeFileSync(join(dir, 'main.wview'), SITE.replace('Hello preview', 'Live reloaded'));
      await page.getByRole('heading', { name: 'Live reloaded' }).waitFor({ timeout: 15_000 });
      writeFileSync(join(dir, 'main.wview'), SITE.replace('Heading(level: 1)', 'Heading(level: "x")'));
      await page.getByTestId('errors').waitFor({ timeout: 15_000 });
      expect(await page.getByTestId('errors').textContent()).toMatch(/WV\d{4}/);
      // the last good build stays visible
      expect(await page.getByRole('heading', { name: 'Live reloaded' }).isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser?.close();
      proc.kill('SIGTERM');
    }
  }, 60_000);

  it('rejects a missing directory', () => {
    const r = run(['preview', 'nope']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('is not a directory');
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('wv lsp', () => {
  it('speaks LSP over stdio (initialize, diagnostics, hover, shutdown/exit)', async () => {
    const proc = spawn(process.execPath, [wv, 'lsp', '--stdio'], { cwd: work, env: env() });
    const writer = new MessageWriter(proc.stdin);
    const got: Message[] = [];
    let wake: (() => void) | null = null;
    new MessageReader(proc.stdout, (m) => {
      got.push(m);
      wake?.();
    });
    const next = async (pred: (m: Message) => boolean): Promise<Message> => {
      for (let i = 0; i < 200; i++) {
        const hit = got.find(pred);
        if (hit) return hit;
        await new Promise<void>((r) => {
          wake = r;
          setTimeout(r, 100);
        });
      }
      throw new Error('timeout');
    };
    const uri = pathToFileURL(join(work, 'site', 'main.wview')).href;
    writer.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { processId: null, rootUri: pathToFileURL(work).href, capabilities: {} } });
    const init = await next((m) => m.id === 1);
    expect((init.result as { capabilities: { hoverProvider: boolean } }).capabilities.hoverProvider).toBe(true);
    writer.write({ jsonrpc: '2.0', method: 'initialized', params: {} });
    writer.write({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'webster-view', version: 1, text: SITE.replace('"Hello preview"', 'nope') } } });
    const diag = await next((m) => m.method === 'textDocument/publishDiagnostics');
    expect((diag.params as { diagnostics: unknown[] }).diagnostics.length).toBeGreaterThan(0);
    writer.write({ jsonrpc: '2.0', id: 2, method: 'textDocument/hover', params: { textDocument: { uri }, position: { line: 8, character: 6 } } });
    const hover = await next((m) => m.id === 2);
    expect(JSON.stringify(hover.result)).toContain('Heading');
    writer.write({ jsonrpc: '2.0', id: 3, method: 'shutdown' });
    await next((m) => m.id === 3);
    writer.write({ jsonrpc: '2.0', method: 'exit' });
    const code = await new Promise<number | null>((r) => proc.on('exit', r));
    expect(code).toBe(0);
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------------------

describe('wv login / publish (OpenAPI-validated stub server)', () => {
  let stub: StubServer;
  const user = fixtures.me({ handle: 'mina' });
  const token = 'wst_' + 'A'.repeat(43);
  const siteId = fixtures.fakeId('sit_', 1);
  const files = new Map<string, { content: string; revision: number }>();
  let published: unknown = null;

  beforeAll(async () => {
    stub = await startStubServer({
      handlers: {
        login: (r) => {
          const b = r.body as { login: string; password: string };
          if (b.password !== 'correct horse battery staple') return { status: 401, body: { error: { code: 'invalid_credentials', message: 'Wrong login or password.', details: {} } } };
          return { status: 200, body: fixtures.authResult(user, token) };
        },
        getMe: (r) => (r.token === token ? { status: 200, body: user } : { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in.', details: {} } } }),
        createSite: (r) => {
          const b = r.body as { kind: string; title: string };
          return { status: 201, body: studioSite({ kind: b.kind, title: b.title }) };
        },
        getStudioSite: () => ({ status: 200, body: studioSite({}) }),
        listSiteFiles: () => ({
          status: 200,
          body: { items: [...files].map(([path, f]) => fileMeta(path, f)), draft_revision: 1, total_bytes: 0 },
        }),
        putSiteFile: (r) => {
          const path = decodeURIComponent(r.pathParams.filePath!);
          const cur = files.get(path);
          const next = { content: (r.body as { content: string }).content, revision: (cur?.revision ?? 0) + 1 };
          files.set(path, next);
          return { status: cur ? 200 : 201, body: fileMeta(path, next) };
        },
        deleteSiteFile: (r) => {
          files.delete(decodeURIComponent(r.pathParams.filePath!));
          return { status: 204 };
        },
        saveVersion: () => ({ status: 201, body: { id: fixtures.fakeId('ver_', 1), site_id: siteId, number: 1, message: 'x', author: null, source_hash: 'a'.repeat(64), file_count: 1, source_bytes: 10, restored_from_version_id: null, published: false, created_at: '2026-11-29T00:00:00Z' } }),
        publishSite: (r) => {
          published = r.body;
          return {
            status: 200,
            body: { id: fixtures.fakeId('pub_', 1), site_id: siteId, build_id: fixtures.fakeId('bld_', 1), version_id: fixtures.fakeId('ver_', 1), status: 'current', visibility: 'public', published_by: user.id, published_at: '2026-11-29T00:00:00Z', ended_at: null, pages: [], share_url: `https://webster.test/s/${siteId}` },
          };
        },
      },
    });
  });
  afterAll(async () => {
    expect(stub.violations).toEqual([]);
    await stub.close();
  });

  function studioSite(over: Record<string, unknown>) {
    return {
      id: siteId, owner_id: user.id, kind: 'page', visibility: 'private', title: 'Preview me', description: '', slug: 'preview-me', lang: 'ko-KR', category: null, tags: [], cover: null, comments_enabled: true, reactions_enabled: true, state: 'draft', published_build_id: null, first_published_at: null, last_published_at: null, head_version_id: null, draft_revision: 1, template_listing_id: null, share_url: `https://webster.test/s/${siteId}`, deleted_at: null, created_at: '2026-11-29T00:00:00Z', updated_at: '2026-11-29T00:00:00Z',
      ...over,
    };
  }
  function fileMeta(path: string, f: { content: string; revision: number }) {
    return { path, kind: path.split('.').pop(), bytes: f.content.length, sha256: 'b'.repeat(64), revision: f.revision, updated_at: '2026-11-29T00:00:00Z', updated_by: user.id };
  }

  it('logs in with the password on stdin and stores the token with mode 0600', async () => {
    expect((await runAsync(['login', '--server', stub.url, '--login', 'mina', '--password-stdin'], 'wrong\n')).code).toBe(1);
    const r = await runAsync(['login', '--server', stub.url, '--login', 'mina', '--password-stdin', '--json'], 'correct horse battery staple\n');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ ok: true, user: { handle: 'mina' } });
    const p = join(configDir, 'credentials.json');
    expect(JSON.parse(readFileSync(p, 'utf8')).token).toBe(token);
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect((await runAsync(['login', '--server', stub.url, '--login', 'mina'])).code).toBe(2); // password never as an argument
  });

  it('refuses to publish without explicit confirmation and changes nothing on the server', async () => {
    const before = stub.requests.length;
    const r = await runAsync(['publish', 'site', '--create']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--confirm');
    expect(stub.requests.slice(before).filter((q) => q.method !== 'GET')).toEqual([]);
    expect(published).toBeNull();
  });

  it('refuses a project with errors before contacting the server', async () => {
    mkdirSync(join(work, 'bad'));
    writeFileSync(join(work, 'bad', 'main.wview'), SITE.replace('Heading(level: 1)', 'Heading(level: "x")'));
    const before = stub.requests.length;
    const r = await runAsync(['publish', 'bad', '--create', '--confirm']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/WV\d{4}/);
    expect(stub.requests.length).toBe(before);
  });

  it('creates the site, syncs files, saves a version and publishes with confirm: true', async () => {
    files.set('old.wcomp', { content: 'webster 1.0\n', revision: 3 });
    const r = await runAsync(['publish', 'site', '--create', '--confirm', '--visibility', 'public', '--message', 'first', '--json']);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out).toMatchObject({ ok: true, siteId, version: 1, visibility: 'public', shareUrl: `https://webster.test/s/${siteId}` });
    expect(out.files).toMatchObject({ written: ['main.wview'], deleted: ['old.wcomp'] });
    expect(published).toMatchObject({ confirm: true, visibility: 'public' });
    expect(files.get('main.wview')!.content).toBe(SITE);
    expect(JSON.parse(readFileSync(join(work, 'site', '.webster.json'), 'utf8'))).toEqual({ siteId, server: stub.url.replace(/\/$/, '') });
    const ops = stub.requests.map((q) => q.operationId);
    expect(ops.indexOf('saveVersion')).toBeLessThan(ops.indexOf('publishSite'));
    expect(stub.requests.find((q) => q.operationId === 'publishSite')!.authMode).toBe('bearer');
    // linked project: no --create needed the second time
    expect((await runAsync(['publish', 'site', '--confirm'])).code).toBe(0);
  });

  it('logs out', async () => {
    expect((await runAsync(['logout'])).out).toContain('logged out');
    expect(existsSync(join(configDir, 'credentials.json'))).toBe(false);
    expect((await runAsync(['publish', 'site', '--confirm'])).code).toBe(2);
  });
});
