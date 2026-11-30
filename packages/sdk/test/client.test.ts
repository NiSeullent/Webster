import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, NetworkError, collectAll, createClient, isNotImplemented, paginate, uploadMedia, type Schema } from '../src/index.js';
import { errorBody, fakeId, fixtures, startStubServer, type StubServer } from '../src/testing/index.js';

let stub: StubServer;

beforeAll(async () => {
  stub = await startStubServer();
});
afterAll(async () => {
  await stub.close();
});
afterEach(() => {
  const v = [...stub.violations];
  stub.reset();
  expect(v, 'contract violations').toEqual([]);
});

describe('createClient', () => {
  it('logs in with a snake_case JSON body and parses the AuthResult', async () => {
    const user = fixtures.me();
    stub.setHandler('login', (req) => {
      expect(req.body).toEqual({ login: 'jane', password: 'correct horse', client_kind: 'web' });
      return { status: 200, body: fixtures.authResult(user), headers: { 'set-cookie': 'wst=x; HttpOnly; Path=/' } };
    });
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'cookie' } });
    const res = await api.call('login', { body: { login: 'jane', password: 'correct horse', client_kind: 'web' } });
    expect(res.user.display_name).toBe('Jane Doe');
    expect(res.token).toMatch(/^wst_/);
  });

  it('cookie mode sends X-Webster-CSRF: 1 on every request (ADR-0304)', async () => {
    const user = fixtures.userProfile();
    stub.setHandler('followUser', () => ({ status: 200, body: { user_id: user.id, following: true, follower_count: 1 } }));
    stub.setHandler('getMe', () => ({ status: 200, body: fixtures.me() }));
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'cookie' }, headers: { cookie: 'wst=wst_abc' } });
    const r = await api.call('followUser', { path: { userId: user.id }, body: { via_site_id: fakeId('sit_', 1) } });
    expect(r.following).toBe(true);
    await api.call('getMe');
    expect(stub.requests.map((x) => x.headers['x-webster-csrf'])).toEqual(['1', '1']);
    expect(stub.requests[0]!.authMode).toBe('cookie');
  });

  it('a cookie-authenticated write without the CSRF header is rejected by the contract stub', async () => {
    stub.setHandler('logout', () => ({ status: 204 }));
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'none' }, headers: { cookie: 'wst=wst_abc' } });
    const err = await api.call('logout').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(403);
    expect((err as ApiError).code).toBe('csrf_failed');
    expect(stub.violations.length).toBe(1);
    stub.violations.length = 0;
  });

  it('bearer mode sends Authorization and no CSRF header', async () => {
    stub.setHandler('getMe', (req) => {
      expect(req.authMode).toBe('bearer');
      expect(req.token).toBe('wst_token');
      return { status: 200, body: fixtures.me() };
    });
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'bearer', getToken: async () => 'wst_token' } });
    await api.call('getMe');
    expect(stub.requests[0]!.headers['x-webster-csrf']).toBeUndefined();
  });

  it('maps the error envelope to ApiError (code, message, details, Retry-After)', async () => {
    stub.setHandler('register', () => ({
      status: 409,
      body: errorBody('handle_taken', 'That handle is taken.', { issues: [{ path: '/handle', rule: 'unique', message: 'taken' }] }),
    }));
    stub.setHandler('getMe', () => ({ status: 429, body: errorBody('rate_limited', 'Slow down', {}), headers: { 'retry-after': '7' } }));
    let unauth = 0;
    const api = createClient({ baseUrl: stub.url, onUnauthenticated: () => unauth++ });
    const e1 = (await api
      .call('register', { body: { email: 'a@example.com', password: 'x'.repeat(10), handle: 'jane', display_name: 'J' } })
      .catch((e: unknown) => e)) as ApiError;
    expect(e1).toBeInstanceOf(ApiError);
    expect(e1.status).toBe(409);
    expect(e1.code).toBe('handle_taken');
    expect(e1.known('handle_taken')).toBe(true);
    expect(e1.message).toBe('That handle is taken.');
    expect(e1.details.issues?.[0]?.path).toBe('/handle');
    expect(e1.operationId).toBe('register');
    const e2 = (await api.call('getMe').catch((e: unknown) => e)) as ApiError;
    expect(e2.retryAfterMs).toBe(7000);
    stub.setHandler('getMe', () => ({ status: 401, body: errorBody('session_expired', 'Expired') }));
    await api.call('getMe').catch(() => undefined);
    expect(unauth).toBe(1);
  });

  it('treats 501 not_implemented as a typed, recognisable error', async () => {
    const api = createClient({ baseUrl: stub.url });
    const err = await api.call('listTrendingTags').catch((e: unknown) => e);
    expect(isNotImplemented(err)).toBe(true);
    expect((err as ApiError).notImplemented).toBe(true);
    expect((err as ApiError).code).toBe('not_implemented');
  });

  it('non-envelope error bodies fall back to the status-class code', async () => {
    stub.setHandler('getMe', () => ({ status: 503, body: 'upstream down', headers: { 'content-type': 'text/plain' }, skipValidation: true }));
    const err = (await createClient({ baseUrl: stub.url }).call('getMe').catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe('unavailable');
  });

  it('passes keepalive to fetch only when asked (uploads that must outlive the page, e.g. signals on pagehide)', async () => {
    const seen: RequestInit[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      seen.push(init);
      return new Response(null, { status: 204 });
    }) as unknown as typeof globalThis.fetch;
    const api = createClient({ baseUrl: 'http://api.test', auth: { mode: 'cookie' }, fetch });
    await api.call('logout', { keepalive: true });
    await api.call('logout');
    expect(seen[0]!.keepalive).toBe(true);
    expect(seen[1]!.keepalive).toBeUndefined();
  });

  it('wraps transport failures in NetworkError', async () => {
    const api = createClient({ baseUrl: 'http://127.0.0.1:9' });
    const err = await api.call('getMe').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect((err as NetworkError).code).toBe('network');
  });

  it('generates an Idempotency-Key for operations that declare it, honours explicit keys and false', async () => {
    const uid = fakeId('usr_', 2);
    stub.setHandler('followUser', () => ({ status: 200, body: { user_id: uid, following: true, follower_count: 3 } }));
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'bearer', getToken: () => 'wst_t' } });
    await api.call('followUser', { path: { userId: uid } });
    await api.call('followUser', { path: { userId: uid }, idempotencyKey: 'my-key-1234' });
    await api.call('followUser', { path: { userId: uid }, idempotencyKey: false });
    const keys = stub.requests.map((r) => r.headers['idempotency-key']);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe('my-key-1234');
    expect(keys[2]).toBeUndefined();
    // GET operations never get one
    stub.setHandler('getMe', () => ({ status: 200, body: fixtures.me() }));
    await api.call('getMe');
    expect(stub.requests[3]!.headers['idempotency-key']).toBeUndefined();
  });

  it('percent-encodes path parameters as one segment and encodes query parameters', async () => {
    const siteId = fakeId('sit_', 3);
    stub.setHandler('getSiteFile', (req) => {
      expect(req.pathParams.filePath).toBe('ui/cards.wcomp');
      expect(req.url).toContain('/files/ui%2Fcards.wcomp');
      return { status: 404, body: errorBody('not_found', 'nope') };
    });
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'bearer', getToken: () => 'wst_t' } });
    await api.call('getSiteFile', { path: { siteId, filePath: 'ui/cards.wcomp' } }).catch(() => undefined);
    expect(api.url('listNotifications', { query: { limit: 5, unread_only: true } })).toBe(`${stub.url}/v1/notifications?limit=5&unread_only=true`);
  });

  it('the contract stub rejects requests that drift from openapi.yaml', async () => {
    const api = createClient({ baseUrl: stub.url });
    // limit above the documented maximum (100)
    const err = (await api.call('listNotifications', { query: { limit: 500 } }).catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(400);
    expect(stub.violations.join()).toMatch(/query\.limit/);
    stub.violations.length = 0;
    // body with a camelCase member (not a wire name)
    const e2 = (await api
      .call('login', { body: { login: 'jane', password: 'x', clientKind: 'web' } as never })
      .catch((e: unknown) => e)) as ApiError;
    expect(e2.status).toBe(400);
    expect(stub.violations.join()).toMatch(/clientKind|additional/);
    stub.violations.length = 0;
  });

  it('returns undefined for 204', async () => {
    stub.setHandler('logout', () => ({ status: 204 }));
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'bearer', getToken: () => 'wst_t' } });
    expect(await api.call('logout')).toBeUndefined();
  });
});

describe('pagination', () => {
  it('follows next_cursor until null', async () => {
    const n = (i: number): Schema<'BlockEntry'> => ({ user: fixtures.userSummary({ id: fakeId('usr_', i), handle: `user${i}` }), created_at: '2026-11-29T09:00:00.000Z' });
    stub.setHandler('listBlocks', (req) => {
      const c = req.query.cursor;
      if (!c) return { status: 200, body: fixtures.page([n(1), n(2)], 'c2') };
      if (c === 'c2') return { status: 200, body: fixtures.page([n(3)], 'c3') };
      return { status: 200, body: fixtures.page([n(4)], null) };
    });
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'bearer', getToken: () => 'wst_t' } });
    const pages: number[] = [];
    for await (const p of paginate(api, 'listBlocks', { query: { limit: 2 } })) pages.push(p.items.length);
    expect(pages).toEqual([2, 1, 1]);
    expect(stub.requests.map((r) => r.query)).toEqual([{ limit: 2 }, { limit: 2, cursor: 'c2' }, { limit: 2, cursor: 'c3' }]);
    stub.reset();
    const all = await collectAll(api, 'listBlocks', undefined, 3);
    expect(all.map((b) => b.user.handle)).toEqual(['user1', 'user2', 'user3']);
  });
});

describe('uploadMedia', () => {
  it('sends multipart/form-data that matches MediaUpload', async () => {
    stub.setHandler('uploadMedia', (req) => {
      const body = req.body as Record<string, unknown>;
      expect(body.purpose).toBe('avatar');
      expect(body.file).toMatchObject({ filename: 'me.png', type: 'image/png', size: 4 });
      return {
        status: 201,
        body: {
          id: fakeId('ast_', 1),
          owner_id: fakeId('usr_', 1),
          scope: 'public',
          purpose: 'avatar',
          site_id: null,
          path: null,
          kind: 'image',
          mime: 'image/png',
          bytes: 4,
          sha256: 'b'.repeat(64),
          width: 1,
          height: 1,
          duration_ms: null,
          alt: null,
          placeholder: null,
          status: 'pending',
          url: 'https://media.webster.app/a.png',
          created_at: '2026-11-29T09:00:00.000Z',
        } satisfies Schema<'Asset'>,
      };
    });
    const api = createClient({ baseUrl: stub.url, auth: { mode: 'bearer', getToken: () => 'wst_t' } });
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'me.png', { type: 'image/png' });
    const asset = await uploadMedia(api, { file, purpose: 'avatar' });
    expect(asset.id).toBe(fakeId('ast_', 1));
    expect(stub.requests[0]!.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
  });
});
