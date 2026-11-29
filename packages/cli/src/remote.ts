/**
 * `wv login` / `wv logout` / `wv publish`: talk to a WEBSTER server through @webster/sdk in bearer mode.
 * Credentials live in `<config dir>/credentials.json` (mode 0600): `$WV_CONFIG_DIR`, else
 * `$XDG_CONFIG_HOME/webster`, else `~/.config/webster`. Publishing is an explicit act: it needs `--confirm` or an
 * interactive "yes", and the server additionally requires `confirm: true` (publishSite).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createClient, isApiError, type Schema, type WebsterClient } from '@webster/sdk';

export interface Credentials {
  server: string;
  token: string;
  user: { id: string; handle: string };
  savedAt: string;
}

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.WV_CONFIG_DIR) return env.WV_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'webster');
  return join(homedir(), '.config', 'webster');
}

export function readCredentials(env: NodeJS.ProcessEnv = process.env): Credentials | null {
  const p = join(configDir(env), 'credentials.json');
  if (!existsSync(p)) return null;
  try {
    const c = JSON.parse(readFileSync(p, 'utf8')) as Credentials;
    return c.server && c.token ? c : null;
  } catch {
    return null;
  }
}

export function writeCredentials(c: Credentials, env: NodeJS.ProcessEnv = process.env): string {
  const dir = configDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = join(dir, 'credentials.json');
  writeFileSync(p, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  chmodSync(p, 0o600);
  return p;
}

export function removeCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  const p = join(configDir(env), 'credentials.json');
  if (!existsSync(p)) return false;
  rmSync(p);
  return true;
}

export function normalizeServer(s: string): string {
  const u = new URL(s.includes('://') ? s : `https://${s}`);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('the server URL must be http(s)');
  return u.origin;
}

export function client(server: string, token?: string): WebsterClient {
  return createClient({ baseUrl: server, auth: token ? { mode: 'bearer', getToken: () => token } : { mode: 'none' }, headers: { 'user-agent': 'wv-cli' } });
}

export function describeError(e: unknown): string {
  if (isApiError(e)) {
    const d = e.details as { diagnostics?: { code: string; message: string; file: string; range: { start: { line: number; col: number } } }[] } | undefined;
    const diags = d?.diagnostics?.slice(0, 20).map((x) => `  ${x.code} ${x.file}:${x.range.start.line}:${x.range.start.col} ${x.message}`) ?? [];
    return [`${e.status} ${e.code}: ${e.message}`, ...diags].join('\n');
  }
  return e instanceof Error ? e.message : String(e);
}

/** Ask a yes/no question on a TTY. Resolves false when stdin is not interactive. */
export async function confirmTty(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const a = await new Promise<string>((ok) => rl.question(`${question} [y/N] `, ok));
  rl.close();
  return /^y(es)?$/i.test(a.trim());
}

// ---------------------------------------------------------------------------------------------------------------
// Project link (.webster.json in the project directory)
// ---------------------------------------------------------------------------------------------------------------

export interface ProjectLink {
  siteId: string;
  server: string;
}

export function readLink(dir: string): ProjectLink | null {
  const p = join(resolve(dir), '.webster.json');
  if (!existsSync(p)) return null;
  try {
    const l = JSON.parse(readFileSync(p, 'utf8')) as ProjectLink;
    return l.siteId ? l : null;
  } catch {
    return null;
  }
}

export function writeLink(dir: string, l: ProjectLink): void {
  writeFileSync(join(resolve(dir), '.webster.json'), JSON.stringify(l, null, 2) + '\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Publish steps
// ---------------------------------------------------------------------------------------------------------------

export interface SyncResult {
  written: string[];
  deleted: string[];
  unchanged: string[];
}

/** Make the server's working copy equal to the local files (unconditional writes; remote-only files deleted). */
export async function syncFiles(api: WebsterClient, siteId: string, files: Record<string, string>): Promise<SyncResult> {
  const remote = await api.call('listSiteFiles', { path: { siteId } });
  const res: SyncResult = { written: [], deleted: [], unchanged: [] };
  const { createHash } = await import('node:crypto');
  const byPath = new Map(remote.items.map((f) => [f.path, f]));
  for (const [path, content] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const sha = createHash('sha256').update(content, 'utf8').digest('hex');
    if (byPath.get(path)?.sha256 === sha) {
      res.unchanged.push(path);
      continue;
    }
    await api.call('putSiteFile', { path: { siteId, filePath: path }, body: { content } });
    res.written.push(path);
  }
  for (const f of remote.items) {
    if (files[f.path] === undefined) {
      await api.call('deleteSiteFile', { path: { siteId, filePath: f.path }, query: { base_revision: f.revision } });
      res.deleted.push(f.path);
    }
  }
  return res;
}

export type SiteKind = Schema<'SiteKind'>;
export type Visibility = Schema<'Visibility'>;
