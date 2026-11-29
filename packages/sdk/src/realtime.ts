/**
 * Realtime client for `GET /v1/ws` (docs/spec/realtime.md, Part A).
 *
 * - Subprotocol `webster.v1`; bearer auth via the `bearer.<token>` subprotocol entry (RT-1.3 #2) or, with a
 *   header-capable socket factory (React Native, Node `ws`), via `Authorization`; cookie auth on the web.
 * - Envelope `{ type, id, ts, data }`; client requests (`subscribe`, `unsubscribe`, `read`, `ping`) are correlated
 *   with `data.reply_to` of `ack` / `pong` / `error`.
 * - Application heartbeat every `heartbeat_sec` (25 s) while idle (RT-5.1); a missing pong closes and reconnects.
 * - Reconnect with exponential backoff and full jitter `random(0, min(30 s, 0.5 s · 2^attempt))`, reset after 60 s
 *   of uptime (RT-6.1); resume from the last durable `evt_` id (RT-6.2); close codes per RT-5.4.
 * - De-duplication by event id and by `message.id` (RT-6.5); subscriptions are restored after reconnects.
 */
import type { components } from './generated/openapi.js';

type S = components['schemas'];

/** Server → client frames (realtime.md §4). */
export interface RealtimeEventMap {
  hello: {
    connection_id: string;
    user_id: string;
    heartbeat_sec: number;
    resume: 'ok' | 'gap' | 'none';
    server_time: string;
    limits: { max_subscriptions: number; max_frame_bytes: number };
  };
  pong: { reply_to: string };
  ack: { reply_to: string };
  'message.created': { message: S['Message'] };
  'message.deleted': { conversation_id: string; message_id: string; deleted_at: string };
  'message.read': { conversation_id: string; user_id: string; message_id: string; read_at: string };
  typing: { conversation_id: string; user_id: string; state: 'start' | 'stop' };
  'conversation.updated': {
    conversation: S['Conversation'];
    change: 'created' | 'members' | 'title' | 'avatar' | 'membership' | 'request_accepted' | 'left' | 'removed';
  };
  'notification.created': { notification: S['Notification']; unread_count: number };
  'guestbook.entry.created': { guestbook_id: string; entry: S['GuestbookEntry'] };
  presence: { user_id: string; status: 'online' | 'offline'; last_seen_at: string | null };
  'build.completed': { site_id: string; build: S['Build'] };
  error: { reply_to?: string; code: string; message: string; details?: Record<string, unknown> };
}
export type RealtimeEventType = keyof RealtimeEventMap;

/** Durable (replayable) event types, marked **D** in realtime.md §4. */
export const DURABLE_EVENT_TYPES = [
  'message.created',
  'message.deleted',
  'message.read',
  'conversation.updated',
  'notification.created',
  'guestbook.entry.created',
  'build.completed',
] as const satisfies readonly RealtimeEventType[];

export interface Envelope<T extends string = string, D = Record<string, unknown>> {
  type: T;
  id: string;
  ts: string;
  data: D;
}

export type RealtimeState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface ClientEvents {
  state: { state: RealtimeState };
  /** Every server frame, including unknown types. */
  frame: Envelope;
  /** `hello.resume === 'gap'`: resync over REST (listConversations, listMessages?after=, getUnreadNotificationCount). */
  gap: RealtimeEventMap['hello'];
  /** Socket closed. `reconnectInMs` is null when the client will not reconnect. */
  close: { code: number; reason: string; reconnectInMs: number | null };
  /** Close 4003: session revoked. The client stops; the app should sign out locally. */
  revoked: { code: number; reason: string };
}

type AnyEvents = { [K in RealtimeEventType]: Envelope<K, RealtimeEventMap[K]> } & ClientEvents;

/** Minimal WebSocket surface shared by browsers, React Native, undici and `ws`. */
export interface WebSocketLike {
  readonly readyState: number;
  readonly protocol?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type WebSocketFactory = (url: string, protocols: string[], headers: Record<string, string>) => WebSocketLike;

export interface RealtimeTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export interface EventIdStore {
  load(): string | null | Promise<string | null>;
  save(id: string): void | Promise<void>;
}

export interface RealtimeOptions {
  /** `ws(s)://host/v1/ws`. Use {@link realtimeUrl} to derive it from an API base URL. */
  url: string;
  auth: { mode: 'cookie' } | { mode: 'bearer'; getToken: () => string | null | undefined | Promise<string | null | undefined> };
  /**
   * How a bearer token is sent: `subprotocol` (default, works in browsers) or `header` (`Authorization`; the
   * factory must support headers, e.g. React Native or Node `ws`).
   */
  bearerTransport?: 'subprotocol' | 'header';
  /** Defaults to the global `WebSocket` (headers ignored). */
  createWebSocket?: WebSocketFactory;
  /** Persists the last durable event id (RT-6.2). Default: in memory. */
  eventIdStore?: EventIdStore;
  /** Called on close 4001 before reconnecting; resolve false to stop (e.g. session could not be refreshed). */
  onUnauthenticated?: () => boolean | Promise<boolean>;
  /** Injected for tests. */
  random?: () => number;
  timers?: RealtimeTimers;
  /** Wait this long for a `pong` before treating the socket as dead. Default 10 000. */
  pongTimeoutMs?: number;
  /** Timeout of `subscribe` / `unsubscribe` / `read` / `ping`. Default 10 000. */
  requestTimeoutMs?: number;
  /** Heartbeat before the first `hello` (then `heartbeat_sec`). Default 25 000. */
  heartbeatMs?: number;
  /** Uptime after which the backoff attempt counter resets. Default 60 000 (RT-6.1). */
  stableAfterMs?: number;
}

export const REALTIME_SUBPROTOCOL = 'webster.v1';

/** Derives the WebSocket URL from an API base URL (`''` = current page origin). */
export function realtimeUrl(apiBaseUrl: string): string {
  let base = apiBaseUrl.replace(/\/+$/, '');
  if (!base) {
    const loc = (globalThis as { location?: { origin?: string } }).location;
    if (!loc?.origin) throw new TypeError('realtimeUrl: an absolute API base URL is required outside a browser');
    base = loc.origin;
  }
  return base.replace(/^http(s?):\/\//i, (_, s: string) => `ws${s}://`) + '/v1/ws';
}

/** Backoff delay per RT-6.1: random(0, min(30 s, 0.5 s · 2^attempt)). */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const cap = Math.min(30_000, 500 * 2 ** Math.max(0, attempt));
  return Math.floor(random() * cap);
}

interface Pending {
  resolve: (v: Envelope) => void;
  reject: (e: Error) => void;
  timer: unknown;
}

export class RealtimeRequestError extends Error {
  override readonly name = 'RealtimeRequestError';
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

const OPEN = 1;
const DEDUPE_WINDOW = 1000;

export class RealtimeClient {
  private ws: WebSocketLike | null = null;
  private _state: RealtimeState = 'idle';
  private listeners = new Map<string, Set<(e: never) => void>>();
  private pending = new Map<string, Pending>();
  private subscriptions = new Set<string>();
  private outbox: string[] = [];
  private seq = 0;
  private attempt = 0;
  private lastEventId: string | null = null;
  private lastEventLoaded = false;
  private seenEvents: string[] = [];
  private seenEventSet = new Set<string>();
  private seenMessages: string[] = [];
  private seenMessageSet = new Set<string>();
  private typingSentAt = new Map<string, number>();
  private heartbeatMs: number;
  private heartbeatTimer: unknown = null;
  private pongTimer: unknown = null;
  private stableTimer: unknown = null;
  private reconnectTimer: unknown = null;
  private wantOpen = false;
  private _hello: RealtimeEventMap['hello'] | null = null;
  private readonly timers: RealtimeTimers;
  private readonly random: () => number;

  constructor(private readonly options: RealtimeOptions) {
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
    };
    this.random = options.random ?? Math.random;
    this.heartbeatMs = options.heartbeatMs ?? 25_000;
  }

  get state(): RealtimeState {
    return this._state;
  }

  /** The last `hello` of the current connection. */
  get hello(): RealtimeEventMap['hello'] | null {
    return this._hello;
  }

  /** Last processed durable event id (resume cursor). */
  get resumeId(): string | null {
    return this.lastEventId;
  }

  on<K extends keyof AnyEvents>(type: K, listener: (event: AnyEvents[K]) => void): () => void {
    let set = this.listeners.get(type as string);
    if (!set) this.listeners.set(type as string, (set = new Set()));
    set.add(listener as (e: never) => void);
    return () => this.off(type, listener);
  }

  off<K extends keyof AnyEvents>(type: K, listener: (event: AnyEvents[K]) => void): void {
    this.listeners.get(type as string)?.delete(listener as (e: never) => void);
  }

  private emit<K extends keyof AnyEvents>(type: K, event: AnyEvents[K]): void {
    const set = this.listeners.get(type as string);
    if (!set) return;
    for (const l of [...set]) {
      try {
        (l as (e: AnyEvents[K]) => void)(event);
      } catch (e) {
        // A listener error must not break the socket loop.
        queueMicrotask(() => {
          throw e;
        });
      }
    }
  }

  private setState(state: RealtimeState): void {
    if (this._state === state) return;
    this._state = state;
    this.emit('state', { state });
  }

  /** Opens the connection (idempotent). Reconnects automatically until `close()`. */
  connect(): void {
    this.wantOpen = true;
    if (this.ws || this.reconnectTimer) return;
    void this.open();
  }

  /** Closes the socket and stops reconnecting. Pending requests reject. */
  close(): void {
    this.wantOpen = false;
    this.clearTimer('reconnectTimer');
    this.stopHeartbeat();
    this.clearTimer('stableTimer');
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      try {
        ws.close(1000, 'client closed');
      } catch {
        /* ignore */
      }
    }
    this.failPending(new RealtimeRequestError('closed', 'connection closed'));
    this.outbox = [];
    this.setState('closed');
  }

  /** Opens a conversation view (RT-3). Restored automatically after reconnects. */
  async subscribe(conversationId: string): Promise<void> {
    this.subscriptions.add(conversationId);
    await this.request('subscribe', { conversation_id: conversationId });
  }

  async unsubscribe(conversationId: string): Promise<void> {
    const had = this.subscriptions.delete(conversationId);
    this.typingSentAt.delete(conversationId);
    if (had && this._state === 'open') await this.request('unsubscribe', { conversation_id: conversationId });
  }

  /** Sends `typing` (not acknowledged). `start` is throttled to once per 3 s per conversation. */
  typing(conversationId: string, state: 'start' | 'stop'): void {
    const now = this.timers.now();
    if (state === 'start') {
      const last = this.typingSentAt.get(conversationId);
      if (last !== undefined && now - last < 3000) return;
      this.typingSentAt.set(conversationId, now);
    } else {
      this.typingSentAt.delete(conversationId);
    }
    this.sendFrame('typing', { conversation_id: conversationId, state }, this.nextId());
  }

  /** Marks a conversation read up to a message (same as REST markConversationRead). */
  async read(conversationId: string, messageId: string): Promise<void> {
    await this.request('read', { conversation_id: conversationId, message_id: messageId });
  }

  /** Application ping; resolves with the round-trip time in ms. */
  async ping(): Promise<number> {
    const t0 = this.timers.now();
    await this.request('ping', {});
    return this.timers.now() - t0;
  }

  private nextId(): string {
    this.seq = (this.seq + 1) % 1_000_000_000;
    return `c${this.seq}`;
  }

  private request(type: string, data: Record<string, unknown>): Promise<Envelope> {
    const id = this.nextId();
    return new Promise<Envelope>((resolve, reject) => {
      const timer = this.timers.setTimeout(() => {
        this.pending.delete(id);
        reject(new RealtimeRequestError('timeout', `${type} timed out`));
      }, this.options.requestTimeoutMs ?? 10_000);
      this.pending.set(id, { resolve, reject, timer });
      this.sendFrame(type, data, id);
    });
  }

  private sendFrame(type: string, data: Record<string, unknown>, id: string): void {
    const frame = JSON.stringify({ type, id, ts: new Date(this.timers.now()).toISOString(), data });
    if (this.ws && this.ws.readyState === OPEN && this._state === 'open') {
      this.ws.send(frame);
      this.scheduleHeartbeat();
    } else if (type !== 'typing' && type !== 'ping') {
      this.outbox.push(frame);
    }
  }

  private async open(): Promise<void> {
    if (!this.wantOpen) return;
    this.setState(this.attempt === 0 && this._state !== 'reconnecting' ? 'connecting' : 'reconnecting');
    if (!this.lastEventLoaded) {
      this.lastEventLoaded = true;
      try {
        this.lastEventId = (await this.options.eventIdStore?.load()) ?? this.lastEventId;
      } catch {
        /* storage errors only lose the resume cursor */
      }
    }
    const protocols = [REALTIME_SUBPROTOCOL];
    const headers: Record<string, string> = {};
    if (this.options.auth.mode === 'bearer') {
      let token: string | null | undefined;
      try {
        token = await this.options.auth.getToken();
      } catch {
        token = null;
      }
      if (token) {
        if (this.options.bearerTransport === 'header') headers['Authorization'] = `Bearer ${token}`;
        else protocols.push(`bearer.${token}`);
      }
    }
    if (!this.wantOpen) return;
    const url = this.lastEventId ? `${this.options.url}${this.options.url.includes('?') ? '&' : '?'}resume=${encodeURIComponent(this.lastEventId)}` : this.options.url;
    let ws: WebSocketLike;
    try {
      const factory =
        this.options.createWebSocket ??
        ((u: string, p: string[]) => {
          const W = (globalThis as { WebSocket?: new (u: string, p: string[]) => WebSocketLike }).WebSocket;
          if (!W) throw new Error('WebSocket is not available; pass createWebSocket');
          return new W(u, p);
        });
      ws = factory(url, protocols, headers);
    } catch {
      this.scheduleReconnect(1011, 'socket construction failed');
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      // Wait for `hello` before flushing (the server sends it first).
    };
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onerror = () => {
      /* followed by onclose */
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopHeartbeat();
      this.clearTimer('stableTimer');
      this.failPending(new RealtimeRequestError('disconnected', 'connection lost'));
      this.handleClose(ev.code, ev.reason ?? '');
    };
  }

  private onMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let env: Envelope;
    try {
      env = JSON.parse(raw) as Envelope;
    } catch {
      return;
    }
    if (!env || typeof env.type !== 'string' || typeof env.data !== 'object' || env.data === null) return;
    this.scheduleHeartbeat();
    this.emit('frame', env);
    const data = env.data as Record<string, unknown>;

    switch (env.type) {
      case 'hello': {
        const hello = data as unknown as RealtimeEventMap['hello'];
        this._hello = hello;
        if (typeof hello.heartbeat_sec === 'number' && hello.heartbeat_sec > 0) this.heartbeatMs = hello.heartbeat_sec * 1000;
        this.setState('open');
        this.clearTimer('stableTimer');
        this.stableTimer = this.timers.setTimeout(() => {
          this.stableTimer = null;
          this.attempt = 0;
        }, this.options.stableAfterMs ?? 60_000);
        this.emit('hello', env as AnyEvents['hello']);
        if (hello.resume === 'gap') this.emit('gap', hello);
        this.flushAfterHello();
        return;
      }
      case 'ack':
      case 'pong':
      case 'error': {
        const replyTo = data.reply_to;
        if (env.type === 'pong') this.clearTimer('pongTimer');
        if (typeof replyTo === 'string') {
          const p = this.pending.get(replyTo);
          if (p) {
            this.pending.delete(replyTo);
            this.timers.clearTimeout(p.timer);
            if (env.type === 'error') p.reject(new RealtimeRequestError(String(data.code ?? 'internal'), String(data.message ?? ''), data.details as Record<string, unknown>));
            else p.resolve(env);
          }
        }
        if (env.type === 'error') this.emit('error', env as AnyEvents['error']);
        return;
      }
    }

    const durable = (DURABLE_EVENT_TYPES as readonly string[]).includes(env.type);
    if (durable && typeof env.id === 'string') {
      if (this.seenEventSet.has(env.id)) return;
      remember(this.seenEvents, this.seenEventSet, env.id);
    }
    if (env.type === 'message.created') {
      const mid = (data.message as { id?: unknown } | undefined)?.id;
      if (typeof mid === 'string') {
        if (this.seenMessageSet.has(mid)) {
          this.saveCursor(env, durable);
          return;
        }
        remember(this.seenMessages, this.seenMessageSet, mid);
      }
    }
    this.emit(env.type as RealtimeEventType, env as never);
    this.saveCursor(env, durable);
  }

  private saveCursor(env: Envelope, durable: boolean): void {
    if (durable && typeof env.id === 'string' && env.id.startsWith('evt_')) {
      this.lastEventId = env.id;
      try {
        void this.options.eventIdStore?.save(env.id);
      } catch {
        /* ignore */
      }
    }
  }

  private flushAfterHello(): void {
    const ws = this.ws;
    if (!ws) return;
    // Restore subscriptions first (they are not part of the replay), then queued frames.
    const queued = this.outbox;
    this.outbox = [];
    const queuedSubs = new Set<string>();
    for (const f of queued) {
      try {
        const e = JSON.parse(f) as Envelope;
        if (e.type === 'subscribe') queuedSubs.add(String(e.data.conversation_id));
      } catch {
        /* ignore */
      }
    }
    for (const cid of this.subscriptions) {
      if (queuedSubs.has(cid)) continue;
      const id = this.nextId();
      ws.send(JSON.stringify({ type: 'subscribe', id, ts: new Date(this.timers.now()).toISOString(), data: { conversation_id: cid } }));
    }
    for (const f of queued) ws.send(f);
    this.scheduleHeartbeat();
  }

  private handleClose(code: number, reason: string): void {
    if (!this.wantOpen) {
      this.setState('closed');
      return;
    }
    switch (code) {
      case 4003:
        this.wantOpen = false;
        this.setState('closed');
        this.emit('close', { code, reason, reconnectInMs: null });
        this.emit('revoked', { code, reason });
        return;
      case 4009:
        this.wantOpen = false;
        this.setState('closed');
        this.emit('close', { code, reason, reconnectInMs: null });
        return;
      case 4001: {
        const cb = this.options.onUnauthenticated;
        if (!cb) {
          this.scheduleReconnect(code, reason);
          return;
        }
        this.setState('reconnecting');
        void Promise.resolve()
          .then(cb)
          .catch(() => false)
          .then((ok) => {
            if (ok && this.wantOpen) this.scheduleReconnect(code, reason);
            else {
              this.wantOpen = false;
              this.setState('closed');
              this.emit('close', { code, reason, reconnectInMs: null });
            }
          });
        return;
      }
      default:
        this.scheduleReconnect(code, reason);
    }
  }

  private scheduleReconnect(code: number, reason: string): void {
    let delay: number;
    if (code === 4008) delay = 0;
    else if (code === 4029) delay = 30_000 + backoffDelay(this.attempt, this.random);
    else delay = backoffDelay(this.attempt, this.random);
    this.attempt++;
    this.setState('reconnecting');
    this.emit('close', { code, reason, reconnectInMs: delay });
    this.clearTimer('reconnectTimer');
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null;
      void this.open();
    }, delay);
  }

  private scheduleHeartbeat(): void {
    this.clearTimer('heartbeatTimer');
    if (!this.ws || this._state !== 'open') return;
    this.heartbeatTimer = this.timers.setTimeout(() => {
      this.heartbeatTimer = null;
      const ws = this.ws;
      if (!ws || ws.readyState !== OPEN) return;
      if (this.pongTimer !== null) return; // still waiting for the previous pong; its deadline stands
      const id = this.nextId();
      ws.send(JSON.stringify({ type: 'ping', id, ts: new Date(this.timers.now()).toISOString(), data: {} }));
      this.pongTimer = this.timers.setTimeout(() => {
        this.pongTimer = null;
        if (this.ws === ws) {
          try {
            ws.close(4000, 'heartbeat timeout');
          } catch {
            /* ignore */
          }
          // Some implementations do not fire onclose for a client-initiated close on a dead link.
          if (this.ws === ws) {
            ws.onclose?.({ code: 1006, reason: 'heartbeat timeout' });
          }
        }
      }, this.options.pongTimeoutMs ?? 10_000);
      this.scheduleHeartbeat();
    }, this.heartbeatMs);
  }

  private stopHeartbeat(): void {
    this.clearTimer('heartbeatTimer');
    this.clearTimer('pongTimer');
  }

  private clearTimer(name: 'heartbeatTimer' | 'pongTimer' | 'stableTimer' | 'reconnectTimer'): void {
    const h = this[name];
    if (h !== null && h !== undefined) this.timers.clearTimeout(h);
    this[name] = null;
  }

  private failPending(err: Error): void {
    for (const [id, p] of this.pending) {
      this.timers.clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }
}

function remember(list: string[], set: Set<string>, id: string): void {
  list.push(id);
  set.add(id);
  if (list.length > DEDUPE_WINDOW) set.delete(list.shift()!);
}

export function createRealtimeClient(options: RealtimeOptions): RealtimeClient {
  return new RealtimeClient(options);
}
