/**
 * Direct (bearer) calls to the real Go API for test setup: accounts and the Studio publish flow (createSite →
 * putSiteFile → saveVersion → publishSite with confirm, which runs the sandboxed release compile).
 */
import { createClient, type Schema, type WebsterClient } from '@webster/sdk';

export const API = process.env.WEBSTER_E2E_API ?? `http://localhost:${process.env.API_PORT ?? '18008'}`;

export interface TestUser {
  id: string;
  handle: string;
  email: string;
  password: string;
  token: string;
  api: WebsterClient;
}

const run = Date.now().toString(36).slice(-6);
let seq = 0;

export async function register(name: string): Promise<TestUser> {
  const handle = `${name}_${run}${++seq}`.toLowerCase().slice(0, 30);
  const email = `${handle}@example.test`;
  const password = 'correct horse battery staple';
  const anon = createClient({ baseUrl: API, auth: { mode: 'none' } });
  const r = await anon.call('register', { body: { email, password, handle, display_name: name.replace(/^./, (c) => c.toUpperCase()), client_kind: 'cli' } });
  const api = createClient({ baseUrl: API, auth: { mode: 'bearer', getToken: () => r.token } });
  return { id: r.user.id, handle, email, password, token: r.token, api };
}

export async function publish(owner: TestUser, files: Record<string, string>, opts: { slug: string; title?: string; visibility?: Schema<'Visibility'>; kind?: Schema<'SiteKind'> }) {
  const created = await owner.api.call('createSite', { body: { kind: opts.kind ?? 'page', title: opts.title ?? opts.slug, slug: opts.slug, visibility: opts.visibility ?? 'public' } });
  const siteId = created.id;
  for (const [p, content] of Object.entries(files)) {
    await owner.api.call('putSiteFile', { path: { siteId, filePath: p }, body: { content } });
  }
  const ver = await owner.api.call('saveVersion', { path: { siteId }, body: { message: 'e2e' } });
  const pub = await owner.api.call('publishSite', { path: { siteId }, body: { version_id: ver.id, confirm: true } });
  return { siteId, buildId: pub.build_id, pages: pub.pages };
}

export async function setVisibility(owner: TestUser, siteId: string, visibility: Schema<'Visibility'>) {
  await owner.api.call('updateSiteSettings', { path: { siteId }, body: { visibility } });
}

export async function raw(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(API + path, init);
}
