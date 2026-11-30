#!/usr/bin/env node
/**
 * Local stub of the WEBSTER API for the web smoke tests (and for running the web app without the Go server).
 *
 * It is the OpenAPI-validating stub of @webster/sdk/testing: every request is checked against docs/api/openapi.yaml
 * (including the CSRF header on cookie-authenticated writes) and every response below is validated against the
 * documented schema. Implemented: auth (register / login / logout / me / sessions), users (profile by id / handle,
 * profile update), the unread count, one demo public site + Open Graph, and a minimal /v1/ws hello. Every other
 * operation answers 501 not_implemented; the web app renders that as its regular error state (G8.10 — there is no
 * "coming soon" state: every module of the real server is built).
 *
 *   node tests/stub-api.mjs            # port 19080 (agent 08: 19000 + 8·10 + 0)
 *   STUB_PORT=19081 node tests/stub-api.mjs
 */
import { WebSocketServer } from 'ws';
import { createSampler, errorBody, fakeId, fixtures, randomId, randomToken, startStubServer } from '@webster/sdk/testing';

const PORT = Number(process.env.STUB_PORT ?? 19080);
const WEB_ORIGINS = (process.env.WEBSTER_ALLOWED_ORIGINS ?? 'http://localhost:13008,http://127.0.0.1:13008').split(',');
export const DEMO_SITE_ID = fakeId('sit_', 42);

const sample = await createSampler();
/** @type {Map<string, any>} id → { me, password } */
const users = new Map();
/** @type {Map<string, string>} token → user id */
const sessions = new Map();
/** shareViaDm request bodies (GET /__stub/shares for the smoke test). */
const shares = [];

const cookie = (token, maxAge) => `wst=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
const viewerOf = (req) => (req.token ? users.get(sessions.get(req.token) ?? '') : undefined);
const unauthorized = () => ({ status: 401, body: errorBody('unauthenticated', 'Sign in required') });
const profileOf = (u) => {
  const { email, email_verified, locale, timezone, status, suspended_until, roles, ...profile } = u.me;
  return profile;
};
const findByLogin = (login) => [...users.values()].find((u) => u.me.email === login.toLowerCase() || u.me.handle === login.toLowerCase());

function signIn(u, status) {
  const token = randomToken();
  sessions.set(token, u.me.id);
  return { status, body: fixtures.authResult(u.me, token), headers: { 'set-cookie': cookie(token, 30 * 24 * 3600) } };
}

const stub = await startStubServer({
  port: PORT,
  host: '127.0.0.1',
  allowedOrigins: WEB_ORIGINS,
  log: process.env.STUB_LOG === '1',
  handlers: {
    register(req) {
      const b = req.body;
      if ([...users.values()].some((u) => u.me.handle === b.handle)) return { status: 409, body: errorBody('handle_taken', 'That handle is taken.') };
      if ([...users.values()].some((u) => u.me.email === b.email.toLowerCase())) return { status: 409, body: errorBody('email_taken', 'Email already registered.') };
      const id = randomId('usr_');
      const me = fixtures.me({ id, handle: b.handle, display_name: b.display_name, email: b.email.toLowerCase(), guestbook_id: randomId('gbk_'), timezone: b.timezone ?? 'UTC', created_at: new Date().toISOString() });
      const u = { me, password: b.password };
      users.set(id, u);
      return signIn(u, 201);
    },
    login(req) {
      const u = findByLogin(req.body.login);
      if (!u || u.password !== req.body.password) return { status: 401, body: errorBody('invalid_credentials', 'Wrong email, handle or password.') };
      return signIn(u, 200);
    },
    logout(req) {
      if (!viewerOf(req)) return unauthorized();
      sessions.delete(req.token);
      return { status: 204, headers: { 'set-cookie': cookie('', 0) } };
    },
    getMe(req) {
      const u = viewerOf(req);
      return u ? { status: 200, body: u.me } : unauthorized();
    },
    listSessions(req) {
      const u = viewerOf(req);
      if (!u) return unauthorized();
      return { status: 200, body: fixtures.page([fixtures.session({ id: fakeId('ses_', 1), user_agent: 'Playwright', current: true })]) };
    },
    getUser(req) {
      const u = users.get(req.pathParams.userId);
      return u ? { status: 200, body: profileOf(u) } : { status: 404, body: errorBody('not_found', 'Not found') };
    },
    getUserByHandle(req) {
      const u = [...users.values()].find((x) => x.me.handle === req.pathParams.handle);
      return u ? { status: 200, body: profileOf(u) } : { status: 404, body: errorBody('not_found', 'Not found') };
    },
    updateMyProfile(req) {
      const u = viewerOf(req);
      if (!u) return unauthorized();
      Object.assign(u.me, req.body);
      return { status: 200, body: u.me };
    },
    listUserSites(req) {
      return users.has(req.pathParams.userId) ? { status: 200, body: fixtures.page([]) } : { status: 404, body: errorBody('not_found', 'Not found') };
    },
    getUnreadNotificationCount(req) {
      if (!viewerOf(req)) return unauthorized();
      return { status: 200, body: sample('UnreadCount', { count: 3 }) };
    },
    getPublicSite(req) {
      if (req.pathParams.siteId !== DEMO_SITE_ID) return { status: 404, body: errorBody('not_found', 'Not found') };
      return { status: 200, body: fixtures.publicSite({ id: DEMO_SITE_ID, title: 'Jane Doe — Product Designer' }) };
    },
    listConversations(req) {
      const u = viewerOf(req);
      if (!u) return unauthorized();
      const other = fixtures.userSummary({ id: fakeId('usr_', 7), handle: 'mina', display_name: 'Mina' });
      const me = fixtures.userSummary({ id: u.me.id, handle: u.me.handle, display_name: u.me.display_name });
      const member = (user) => sample('ConversationMember', { user, role: 'member', state: 'active', last_read_message_id: null });
      const conv = sample('Conversation', { id: fakeId('cnv_', 1), kind: 'direct', title: null, avatar: null, members: [member(me), member(other)], member_count: 2, last_message: null });
      return { status: 200, body: { items: [conv], next_cursor: null } };
    },
    shareViaDm(req) {
      if (!viewerOf(req)) return unauthorized();
      shares.push(req.body);
      return { status: 201, body: { messages: [] } };
    },
    createShareLink(req) {
      const code = 'Stub' + String(shares.length + 1000);
      return {
        status: 201,
        body: sample('ShareLink', { code, target_type: req.body.target_type, target_id: req.body.target_id, channel: req.body.channel ?? 'link', short_url: `https://webster.app/c/${code}`, canonical_url: `https://webster.app/s/${req.body.target_id}`, click_count: 0 }),
      };
    },
    getOpenGraph(req) {
      const path = String(req.query.path);
      const site = path.startsWith(`/s/${DEMO_SITE_ID}`);
      return {
        status: 200,
        body: fixtures.openGraph(
          site
            ? { title: 'Jane Doe — Product Designer', description: 'Seoul-based designer', url: `https://webster.app${path}`, canonical_url: `https://webster.app/s/${DEMO_SITE_ID}` }
            : { robots: 'noindex' },
        ),
      };
    },
  },
});

// Minimal realtime endpoint: subprotocol webster.v1, cookie auth, hello + pong (realtime.md Part A).
const wss = new WebSocketServer({ noServer: true, handleProtocols: (p) => (p.has('webster.v1') ? 'webster.v1' : false) });
stub.server.on('upgrade', (req, socket, head) => {
  const token = /(?:^|;\s*)wst=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  const userId = token ? sessions.get(decodeURIComponent(token)) : undefined;
  if (!req.url?.startsWith('/v1/ws') || !userId) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    console.log(`[stub-api] realtime connected (${req.headers['sec-websocket-protocol']})`);
    const send = (type, data) => ws.send(JSON.stringify({ type, id: `eph_${Date.now()}`, ts: new Date().toISOString(), data }));
    send('hello', { connection_id: randomId('evt_'), user_id: userId, heartbeat_sec: 25, resume: 'none', server_time: new Date().toISOString(), limits: { max_subscriptions: 20, max_frame_bytes: 65536 } });
    ws.on('message', (raw) => {
      try {
        const f = JSON.parse(String(raw));
        if (f.type === 'ping') send('pong', { reply_to: f.id });
        else if (f.type === 'subscribe' || f.type === 'unsubscribe' || f.type === 'read') send('ack', { reply_to: f.id });
      } catch {
        ws.close(4400, 'bad frame');
      }
    });
  });
});

console.log(`[stub-api] listening on ${stub.url} (demo site ${DEMO_SITE_ID})`);

const shutdown = async () => {
  if (stub.violations.length) console.error(`[stub-api] contract violations:\n  ${stub.violations.join('\n  ')}`);
  wss.close();
  await stub.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
