/**
 * `wv preview <dir>`: a local HTTP server that renders the project with the real runtime, @webster/renderer-web and
 * the viewport engine in **preview** mode (runtime.md §7.4: platform actions are simulated), with live reload.
 *
 *   GET /                    the preview page
 *   GET /preview-client.js   the browser bundle (dist/preview-client.js, built with the CLI)
 *   GET /api/build           { version, ok, diagnostics, wir?, site?, entry } — compiled on demand (spans on)
 *   GET /api/events          Server-Sent Events: `change` after any source/asset change (live reload)
 *   GET /assets/<path>       project files for `asset("…")` (images, video, audio, fonts), never outside the project
 *
 * The server listens on 127.0.0.1 by default and never writes to the project.
 */
import { existsSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProject } from '@webster/wview-lang';
import { loadTarget } from '../project.js';
import { registerOfficialStdlib } from '../stdlib.js';

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf',
  '.vtt': 'text/vtt',
};

export interface PreviewOptions {
  dir: string;
  port: number;
  host: string;
  entry?: string;
  /** Path of the browser bundle (default: next to the running module). */
  clientPath?: string;
  log?: (s: string) => void;
}

export interface PreviewServer {
  url: string;
  server: Server;
  close(): Promise<void>;
}

/** Locate dist/preview-client.js relative to the running module (bundled wv.mjs or dist/lib/preview/server.js). */
export function locateClient(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [process.env.WV_PREVIEW_CLIENT, join(here, 'preview-client.js'), join(here, '..', '..', 'preview-client.js'), join(here, '..', '..', 'dist', 'preview-client.js')];
  return candidates.find((c): c is string => !!c && existsSync(c));
}

const PAGE = (title: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-visual">
<title>${title.replace(/[<&>"]/g, (c) => `&#${c.charCodeAt(0)};`)} · wv preview</title>
<style>html,body{margin:0;height:100%;font:14px/1.4 system-ui,sans-serif;background:#ececf1;color:#111}#root{height:100%}</style>
</head>
<body><div id="root"></div><script type="module" src="/preview-client.js"></script></body>
</html>`;

export async function startPreview(opts: PreviewOptions): Promise<PreviewServer> {
  registerOfficialStdlib();
  const root = resolve(opts.dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${opts.dir} is not a directory`);
  const clientPath = opts.clientPath ?? locateClient();
  if (!clientPath) throw new Error('preview client bundle not found (build @webster/cli: dist/preview-client.js)');
  let version = 1;
  let cached: { version: number; body: string } | null = null;
  const clients = new Set<ServerResponse>();

  const build = (): string => {
    if (cached?.version === version) return cached.body;
    let body: Record<string, unknown>;
    try {
      const proj = loadTarget(root, opts.entry);
      const r = compileProject({ files: proj.files, entry: proj.entry, options: { spans: true } });
      body = { version, ok: r.ok, entry: proj.entry, diagnostics: r.diagnostics, ...(r.ok && r.wir ? { wir: r.wir } : {}) };
    } catch (e) {
      body = { version, ok: false, entry: '', diagnostics: [{ code: 'WV0001', severity: 'error', message: (e as Error).message, file: '', range: { start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } } }] };
    }
    cached = { version, body: JSON.stringify(body) };
    return cached.body;
  };

  let pending: ReturnType<typeof setTimeout> | null = null;
  const onChange = (file: string | null) => {
    if (file && /(^|[\\/])(\.|node_modules|dist)/.test(file)) return;
    if (pending) clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      version++;
      opts.log?.(`change${file ? `: ${file}` : ''} → reload`);
      for (const c of clients) c.write(`event: change\ndata: ${version}\n\n`);
    }, 80);
  };
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(root, { recursive: true }, (_e, f) => onChange(f ? String(f) : null));
  } catch {
    watcher = watch(root, (_e, f) => onChange(f ? String(f) : null));
  }

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
    res.end(body);
  };

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'method not allowed');
    switch (url.pathname) {
      case '/':
        return send(res, 200, 'text/html; charset=utf-8', PAGE(root.split(sep).pop() ?? 'site'), { 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:" });
      case '/preview-client.js':
        return send(res, 200, 'text/javascript; charset=utf-8', readFileSync(clientPath));
      case '/api/build':
        return send(res, 200, 'application/json', build());
      case '/api/events': {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: hello\ndata: ${version}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
    }
    if (url.pathname.startsWith('/assets/')) {
      let rel: string;
      try {
        rel = decodeURIComponent(url.pathname.slice('/assets/'.length));
      } catch {
        return send(res, 400, 'text/plain', 'bad path');
      }
      const abs = normalize(join(root, rel));
      const inside = relative(root, abs);
      if (!rel || inside.startsWith('..') || inside.split(sep).some((s) => s.startsWith('.')) || !MIME[extname(abs).toLowerCase()] || !existsSync(abs) || !statSync(abs).isFile()) {
        return send(res, 404, 'text/plain', 'not found');
      }
      return send(res, 200, MIME[extname(abs).toLowerCase()]!, readFileSync(abs));
    }
    return send(res, 404, 'text/plain', 'not found');
  };

  // node:http is imported lazily: loading it initialises Node's fetch/undici, which needs WebAssembly — unavailable
  // under the compile sandbox's --jitless (ADR-0651), and wv.mjs must stay loadable there.
  const { createServer } = await import('node:http');
  const server = createServer(handler);
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(opts.port, opts.host, () => ok());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  return {
    url: `http://${opts.host === '0.0.0.0' ? '127.0.0.1' : opts.host}:${port}/`,
    server,
    close: () =>
      new Promise<void>((ok) => {
        watcher?.close();
        for (const c of clients) c.end();
        server.close(() => ok());
      }),
  };
}
