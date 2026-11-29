import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, WebSocket as WsClient, type WebSocket as WsSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import { backoffDelay, createRealtimeClient, realtimeUrl, RealtimeRequestError, type RealtimeClient, type WebSocketLike } from '../src/realtime.js';
import { createSampler, fakeId } from '../src/testing/index.js';

interface Conn {
  socket: WsSocket;
  req: IncomingMessage;
  received: Array<{ type: string; id: string; data: Record<string, unknown> }>;
}

/** Minimal in-process implementation of the server side of realtime.md Part A. */
class FakeRealtimeServer {
  wss!: WebSocketServer;
  conns: Conn[] = [];
  replay: Array<{ type: string; id: string; ts: string; data: unknown }> = [];
  answerPings = true;
  port = 0;
  private seq = 0;

  async start() {
    this.wss = new WebSocketServer({
      port: 0,
      handleProtocols: (protocols) => (protocols.has('webster.v1') ? 'webster.v1' : false),
    });
    await new Promise<void>((ok) => this.wss.on('listening', () => ok()));
    this.port = (this.wss.address() as { port: number }).port;
    this.wss.on('connection', (socket, req) => {
      const conn: Conn = { socket, req, received: [] };
      this.conns.push(conn);
      const url = new URL(req.url ?? '/', 'http://x');
      const resume = url.searchParams.get('resume');
      let status: 'ok' | 'gap' | 'none' = 'none';
      let backlog: typeof this.replay = [];
      if (resume) {
        const i = this.replay.findIndex((e) => e.id === resume);
        status = i >= 0 ? 'ok' : 'gap';
        backlog = i >= 0 ? this.replay.slice(i + 1) : [];
      }
      this.send(socket, 'hello', {
        connection_id: `conn_${this.conns.length}`,
        user_id: fakeId('usr_', 1),
        heartbeat_sec: 25,
        resume: status,
        server_time: new Date().toISOString(),
        limits: { max_subscriptions: 20, max_frame_bytes: 65536 },
      });
      for (const e of backlog) socket.send(JSON.stringify(e));
      socket.on('message', (raw) => {
        const f = JSON.parse(String(raw)) as Conn['received'][number];
        conn.received.push(f);
        if (f.type === 'ping' && this.answerPings) this.send(socket, 'pong', { reply_to: f.id });
        if (f.type === 'subscribe' || f.type === 'unsubscribe' || f.type === 'read') {
          if (f.data.conversation_id === 'cnv_forbidden') this.send(socket, 'error', { reply_to: f.id, code: 'not_found', message: 'no such conversation' });
          else this.send(socket, 'ack', { reply_to: f.id });
        }
      });
    });
  }

  send(socket: WsSocket, type: string, data: unknown, id = `eph_${++this.seq}`) {
    socket.send(JSON.stringify({ type, id, ts: new Date().toISOString(), data }));
  }

  /** Durable event: appended to the replay buffer and delivered to open sockets. */
  durable(type: string, data: unknown, id = fakeId('evt_', ++this.seq)) {
    const e = { type, id, ts: new Date().toISOString(), data };
    this.replay.push(e);
    for (const c of this.conns) if (c.socket.readyState === 1) c.socket.send(JSON.stringify(e));
    return e;
  }

  last() {
    return this.conns[this.conns.length - 1]!;
  }

  async stop() {
    for (const c of this.conns) c.socket.terminate();
    await new Promise<void>((ok) => this.wss.close(() => ok()));
  }
}

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
};

let server: FakeRealtimeServer;
let client: RealtimeClient | null = null;

beforeEach(async () => {
  server = new FakeRealtimeServer();
  await server.start();
});
afterEach(async () => {
  client?.close();
  client = null;
  await server.stop();
});

const url = () => `ws://127.0.0.1:${server.port}/v1/ws`;

describe('RealtimeClient', () => {
  it('derives ws URLs from API base URLs', () => {
    expect(realtimeUrl('http://localhost:18000')).toBe('ws://localhost:18000/v1/ws');
    expect(realtimeUrl('https://webster.app/')).toBe('wss://webster.app/v1/ws');
  });

  it('backoff is full-jitter exponential capped at 30 s (RT-6.1)', () => {
    expect(backoffDelay(0, () => 0.999)).toBe(499);
    expect(backoffDelay(3, () => 0.5)).toBe(2000);
    expect(backoffDelay(20, () => 0.999)).toBe(29_970);
    expect(backoffDelay(5, () => 0)).toBe(0);
  });

  it('authenticates with the bearer.<token> subprotocol and receives hello', async () => {
    client = createRealtimeClient({ url: url(), auth: { mode: 'bearer', getToken: () => 'wst_secret' } });
    const states: string[] = [];
    client.on('state', (s) => states.push(s.state));
    client.connect();
    await until(() => client!.state === 'open');
    expect(server.last().req.headers['sec-websocket-protocol']).toBe('webster.v1, bearer.wst_secret');
    expect(client.hello?.resume).toBe('none');
    expect(states).toEqual(['connecting', 'open']);
  });

  it('can send the bearer token as an Authorization header with a header-capable factory', async () => {
    client = createRealtimeClient({
      url: url(),
      auth: { mode: 'bearer', getToken: () => 'wst_hdr' },
      bearerTransport: 'header',
      createWebSocket: (u, p, h) => new WsClient(u, p, { headers: h }) as unknown as WebSocketLike,
    });
    client.connect();
    await until(() => client!.state === 'open');
    expect(server.last().req.headers.authorization).toBe('Bearer wst_hdr');
    expect(server.last().req.headers['sec-websocket-protocol']).toBe('webster.v1');
  });

  it('subscribe/read resolve on ack, reject on error; ping resolves on pong', async () => {
    client = createRealtimeClient({ url: url(), auth: { mode: 'cookie' } });
    client.connect();
    await client.subscribe('cnv_a');
    await client.read('cnv_a', fakeId('msg_', 1));
    const err = await client.subscribe('cnv_forbidden').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RealtimeRequestError);
    expect((err as RealtimeRequestError).code).toBe('not_found');
    expect(await client.ping()).toBeGreaterThanOrEqual(0);
    const types = server.last().received.map((f) => f.type);
    expect(types).toEqual(['subscribe', 'read', 'subscribe', 'ping']);
    const sub = server.last().received[0]!;
    expect(sub.data).toEqual({ conversation_id: 'cnv_a' });
    expect(sub.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it('throttles typing start to once per 3 s', async () => {
    client = createRealtimeClient({ url: url(), auth: { mode: 'cookie' } });
    client.connect();
    await until(() => client!.state === 'open');
    client.typing('cnv_a', 'start');
    client.typing('cnv_a', 'start');
    client.typing('cnv_a', 'stop');
    client.typing('cnv_a', 'start');
    await until(() => server.last().received.length === 3);
    expect(server.last().received.map((f) => f.data.state)).toEqual(['start', 'stop', 'start']);
  });

  it('emits typed events and de-duplicates by event id and message id (RT-6.5)', async () => {
    const sample = await createSampler();
    client = createRealtimeClient({ url: url(), auth: { mode: 'cookie' } });
    const got: string[] = [];
    client.on('message.created', (e) => got.push(e.data.message.id));
    client.on('notification.created', (e) => got.push(`n${e.data.unread_count}`));
    client.connect();
    await until(() => client!.state === 'open');
    const m = sample('Message', { id: fakeId('msg_', 5) });
    const e1 = server.durable('message.created', { message: m });
    server.send(server.last().socket, 'message.created', { message: m }, e1.id); // same event id
    server.durable('message.created', { message: m }); // new event id, same message id
    server.durable('notification.created', { notification: sample('Notification'), unread_count: 3 });
    server.send(server.last().socket, 'some.future.type', { x: 1 });
    await until(() => got.length >= 2);
    await new Promise((r) => setTimeout(r, 30));
    expect(got).toEqual([m.id, 'n3']);
    expect(client.resumeId).toBe(server.replay[server.replay.length - 1]!.id);
  });

  it('reconnects after 1001 with ?resume=<last evt id>, replays the backlog and restores subscriptions', async () => {
    const saved: string[] = [];
    client = createRealtimeClient({
      url: url(),
      auth: { mode: 'cookie' },
      random: () => 0.5, // first reconnect after 250 ms
      eventIdStore: { load: () => null, save: (id) => void saved.push(id) },
    });
    const seen: string[] = [];
    client.on('conversation.updated', (e) => seen.push(e.id));
    client.connect();
    await client.subscribe('cnv_keep');
    const a = server.durable('conversation.updated', { conversation: {}, change: 'title' });
    await until(() => seen.length === 1);
    server.last().socket.close(1001, 'deploy');
    await until(() => client!.state === 'reconnecting');
    const b = server.durable('conversation.updated', { conversation: {}, change: 'members' }); // missed while away
    await until(() => server.conns.length === 2 && client!.state === 'open');
    await until(() => seen.length === 2);
    expect(new URL(server.last().req.url!, 'http://x').searchParams.get('resume')).toBe(a.id);
    expect(client.hello?.resume).toBe('ok');
    expect(seen).toEqual([a.id, b.id]);
    await until(() => server.last().received.some((f) => f.type === 'subscribe'));
    expect(server.last().received.find((f) => f.type === 'subscribe')!.data).toEqual({ conversation_id: 'cnv_keep' });
    expect(saved).toEqual([a.id, b.id]);
  });

  it('signals a resume gap so the app resyncs over REST', async () => {
    client = createRealtimeClient({ url: url(), auth: { mode: 'cookie' }, eventIdStore: { load: () => fakeId('evt_', 999), save: () => undefined } });
    let gap = false;
    client.on('gap', () => (gap = true));
    client.connect();
    await until(() => gap);
    expect(client.hello?.resume).toBe('gap');
  });

  it('does not reconnect after 4003 (revoked) and emits revoked', async () => {
    client = createRealtimeClient({ url: url(), auth: { mode: 'cookie' }, random: () => 0 });
    let revoked = false;
    client.on('revoked', () => (revoked = true));
    client.connect();
    await until(() => client!.state === 'open');
    server.last().socket.close(4003, 'revoked');
    await until(() => revoked);
    await new Promise((r) => setTimeout(r, 50));
    expect(client.state).toBe('closed');
    expect(server.conns).toHaveLength(1);
  });

  it('reconnects immediately after 4008 (slow consumer)', async () => {
    client = createRealtimeClient({ url: url(), auth: { mode: 'cookie' }, random: () => 0.99 });
    const closes: Array<number | null> = [];
    client.on('close', (c) => closes.push(c.reconnectInMs));
    client.connect();
    await until(() => client!.state === 'open');
    server.last().socket.close(4008, 'slow');
    await until(() => server.conns.length === 2);
    expect(closes[0]).toBe(0);
  });

  it('heartbeats while idle and reconnects when pongs stop', async () => {
    client = createRealtimeClient({ url: url(), auth: { mode: 'cookie' }, heartbeatMs: 40, pongTimeoutMs: 60, random: () => 0 });
    client.connect();
    await until(() => client!.state === 'open');
    // hello carries heartbeat_sec: 25 → override for the test by sending a hello-less wait: use a fresh short interval
    (client as unknown as { heartbeatMs: number }).heartbeatMs = 40;
    server.send(server.last().socket, 'pong', { reply_to: 'nobody' }); // any frame re-arms the idle timer
    await until(() => server.last().received.some((f) => f.type === 'ping'), 2000);
    server.answerPings = false;
    await until(() => server.conns.length >= 2, 3000);
  });

  it('close() stops reconnecting and rejects pending requests', async () => {
    client = createRealtimeClient({ url: url(), auth: { mode: 'cookie' } });
    client.connect();
    await until(() => client!.state === 'open');
    server.answerPings = false;
    const p = client.ping().catch((e: unknown) => e);
    client.close();
    expect(await p).toBeInstanceOf(RealtimeRequestError);
    expect(client.state).toBe('closed');
  });
});
