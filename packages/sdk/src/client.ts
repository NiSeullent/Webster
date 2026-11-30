/**
 * Typed fetch client for the WEBSTER HTTP API (docs/api/openapi.yaml).
 *
 * - Operations are addressed by `operationId`; request/response types come from the generated
 *   `operations` map, wire names unchanged (snake_case, ADR-0001 §3.1).
 * - Auth modes: `cookie` (web; httpOnly `wst` cookie + `X-Webster-CSRF: 1`, ADR-0304), `bearer` (native, CLI),
 *   `none`.
 * - Errors: every non-2xx becomes `ApiError` (`{error:{code,message,details}}`), transport failures `NetworkError`.
 * - `Idempotency-Key`: generated automatically for operations that declare it (or pass your own).
 */
import type { components, operations } from './generated/openapi.js';
import { OPERATIONS, type OperationId, type OperationInfo } from './generated/operations.js';
import { ApiError, NetworkError, apiErrorFromResponse } from './errors.js';

export type Schemas = components['schemas'];
/** Shorthand for a component schema: `Schema<'UserProfile'>`. */
export type Schema<N extends keyof Schemas> = Schemas[N];
export type { OperationId, OperationInfo };
export { OPERATIONS };

type Op<I extends OperationId> = operations[I];
type Params<I extends OperationId> = Op<I> extends { parameters: infer P } ? P : never;
type Field<T, K extends string> = T extends { [P in K]?: infer V } ? NonNullable<V> : never;

/** Path parameters of an operation (`never` when it has none). */
export type PathParams<I extends OperationId> = Field<Params<I>, 'path'>;
/** Query parameters of an operation (`never` when it has none). */
export type QueryParams<I extends OperationId> = Field<Params<I>, 'query'>;

type RequestBodyOf<I extends OperationId> = Op<I> extends { requestBody?: infer B } ? B : never;
type BodyContent<I extends OperationId> = NonNullable<RequestBodyOf<I>> extends { content: infer C } ? C : never;

/** Multipart request bodies accept a FormData (web) or the schema-shaped record, which the client encodes. */
export type MultipartFile = Blob | { uri: string; name: string; type: string };
type MultipartRecord<M> = { [K in keyof M]: M[K] extends string ? string | MultipartFile : M[K] };

/** JSON (or multipart) request body of an operation. */
export type RequestBody<I extends OperationId> = [BodyContent<I>] extends [never]
  ? never
  : BodyContent<I> extends { 'application/json': infer J }
    ? J
    : BodyContent<I> extends { 'multipart/form-data': infer M }
      ? FormData | MultipartRecord<M>
      : BodyInit;

type Responses<I extends OperationId> = Op<I> extends { responses: infer R } ? R : never;
type SuccessStatus = 200 | 201 | 202 | 203 | 204 | 206;
type ContentOf<R> = R extends { content: infer C }
  ? C extends { 'application/json': infer J }
    ? J
    : Response
  : undefined;

/**
 * Success result of an operation: the parsed JSON of any 2xx response, `undefined` for 204, and the raw
 * `Response` for non-JSON content (bundles, SVG).
 */
export type ResponseData<I extends OperationId> = {
  [K in keyof Responses<I>]: K extends SuccessStatus ? ContentOf<Responses<I>[K]> : never;
}[keyof Responses<I>];

type Slot<K extends string, T> = [T] extends [never]
  ? { [P in K]?: never }
  : {} extends T
    ? { [P in K]?: T }
    : { [P in K]: T };

type BodySlot<I extends OperationId> = [RequestBody<I>] extends [never]
  ? { body?: never }
  : Op<I> extends { requestBody: object }
    ? { body: RequestBody<I> }
    : { body?: RequestBody<I> };

export interface CommonInit {
  /**
   * `Idempotency-Key`. Omitted: generated for operations that declare the header. `false`: never send.
   * A string is sent as is (8–128 chars `[A-Za-z0-9_-:.]`).
   */
  idempotencyKey?: string | false;
  /** Extra request headers. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /**
   * `fetch` keepalive: the request outlives the page (unload, pagehide). For small best-effort uploads only — browsers
   * cap the in-flight keepalive body at 64 KiB.
   */
  keepalive?: boolean;
}

/** Init object of `client.call(op, init)`. */
export type CallInit<I extends OperationId> = Slot<'path', PathParams<I>> &
  Slot<'query', QueryParams<I>> &
  BodySlot<I> &
  CommonInit;

type IsOptional<T> = {} extends T ? true : false;
/** Tuple of the remaining `call` arguments: init is optional when nothing in it is required. */
export type CallArgs<I extends OperationId> = IsOptional<CallInit<I>> extends true ? [init?: CallInit<I>] : [init: CallInit<I>];

export type AuthConfig =
  | { mode: 'none' }
  /** Web: credentials included, `X-Webster-CSRF: 1` on every request (ADR-0304). */
  | { mode: 'cookie' }
  /** Native apps and CLI: `Authorization: Bearer wst_…`. Exempt from CSRF. */
  | { mode: 'bearer'; getToken: () => string | null | undefined | Promise<string | null | undefined> };

export interface ClientConfig {
  /** API origin, e.g. `http://localhost:18000`. `''` (default) = same origin (web behind Next rewrites). */
  baseUrl?: string;
  auth?: AuthConfig;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Headers added to every request (e.g. `Accept-Language`, a forwarded `Cookie` on the server). */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  /** Called for every 401 (after the error is built). Use it to drop a stale session. */
  onUnauthenticated?: (error: ApiError) => void;
  /** Key generator for `Idempotency-Key`. Default: UUID v4. */
  generateIdempotencyKey?: () => string;
}

export interface RawRequest {
  operation: OperationInfo;
  url: string;
  init: RequestInit & { headers: Record<string, string> };
}

export interface WebsterClient {
  readonly config: Readonly<Required<Pick<ClientConfig, 'baseUrl'>>> & ClientConfig;
  /** Calls an operation and returns its parsed success body; throws `ApiError` / `NetworkError`. */
  call<I extends OperationId>(operationId: I, ...args: CallArgs<I>): Promise<ResponseData<I>>;
  /** Like `call` but resolves with the raw Response for any status (never throws ApiError). */
  fetchRaw<I extends OperationId>(operationId: I, ...args: CallArgs<I>): Promise<Response>;
  /** Absolute (or origin-relative) URL of an operation with path and query filled in. */
  url<I extends OperationId>(operationId: I, ...args: CallArgs<I>): string;
  /** Builds the request without sending it (used by tests and the realtime client). */
  buildRequest<I extends OperationId>(operationId: I, ...args: CallArgs<I>): Promise<RawRequest>;
  /** Returns a client with a different auth config (same base URL / fetch). */
  withAuth(auth: AuthConfig): WebsterClient;
}

const SAFE_METHODS = new Set(['get', 'head', 'options']);

export function uuidv4(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Fills `{name}` templates; every value is percent-encoded as one segment (ADR-0300 §6). */
export function fillPath(template: string, path: Record<string, unknown> | undefined): string {
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const v = path?.[name];
    if (v === undefined || v === null || v === '') throw new TypeError(`missing path parameter "${name}" for ${template}`);
    return encodeURIComponent(String(v));
  });
}

export function encodeQuery(query: Record<string, unknown> | undefined): string {
  if (!query) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) for (const x of v) sp.append(k, String(x));
    else sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

function isFormData(x: unknown): x is FormData {
  return typeof FormData !== 'undefined' && x instanceof FormData;
}

function toFormData(body: Record<string, unknown>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined || v === null) continue;
    if (typeof Blob !== 'undefined' && v instanceof Blob) {
      const name = (v as { name?: unknown }).name;
      fd.append(k, v, typeof name === 'string' ? name : 'upload');
    } else if (typeof v === 'object' && v && 'uri' in v) {
      // React Native file descriptor ({ uri, name, type }); RN's FormData accepts it as is.
      (fd as unknown as { append(k: string, v: unknown): void }).append(k, v);
    } else {
      fd.append(k, String(v));
    }
  }
  return fd;
}

export function createClient(config: ClientConfig = {}): WebsterClient {
  const baseUrl = (config.baseUrl ?? '').replace(/\/+$/, '');
  const auth: AuthConfig = config.auth ?? { mode: 'none' };
  const genKey = config.generateIdempotencyKey ?? uuidv4;

  function resolveUrl(info: OperationInfo, init: Record<string, unknown> | undefined): string {
    return baseUrl + fillPath(info.path, init?.path as Record<string, unknown> | undefined) + encodeQuery(init?.query as Record<string, unknown> | undefined);
  }

  async function buildRequest(operationId: OperationId, init?: Record<string, unknown>): Promise<RawRequest> {
    const info = OPERATIONS[operationId] as OperationInfo | undefined;
    if (!info) throw new TypeError(`unknown operationId "${String(operationId)}"`);
    const headers: Record<string, string> = { accept: 'application/json' };
    const extra = typeof config.headers === 'function' ? await config.headers() : config.headers;
    if (extra) Object.assign(headers, extra);

    const req: RequestInit & { headers: Record<string, string> } = { method: info.method.toUpperCase(), headers };
    if (auth.mode === 'cookie') {
      req.credentials = 'include';
      headers['x-webster-csrf'] = '1';
    } else if (auth.mode === 'bearer') {
      req.credentials = 'omit';
      const token = await auth.getToken();
      if (token) headers['authorization'] = `Bearer ${token}`;
    } else {
      req.credentials = 'same-origin';
    }

    const body = init?.body;
    if (body !== undefined) {
      if (isFormData(body)) {
        req.body = body;
      } else if (info.body === 'multipart') {
        req.body = toFormData(body as Record<string, unknown>);
      } else if (info.body === 'json') {
        headers['content-type'] = 'application/json';
        req.body = JSON.stringify(body);
      } else {
        req.body = body as BodyInit;
      }
    }

    const key = init?.idempotencyKey as string | false | undefined;
    if (key !== false && info.idempotency !== 'none' && !SAFE_METHODS.has(info.method)) {
      headers['idempotency-key'] = typeof key === 'string' ? key : genKey();
    }

    const h = init?.headers as Record<string, string> | undefined;
    if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
    if (init?.signal) req.signal = init.signal as AbortSignal;
    if (init?.keepalive === true) req.keepalive = true;
    return { operation: info, url: resolveUrl(info, init), init: req };
  }

  async function send(operationId: OperationId, init?: Record<string, unknown>): Promise<Response> {
    const { url, init: req } = await buildRequest(operationId, init);
    const f = config.fetch ?? globalThis.fetch;
    if (!f) throw new NetworkError('fetch is not available', undefined, operationId);
    try {
      return await f(url, req);
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') throw e;
      throw new NetworkError(`request failed: ${(e as Error)?.message ?? String(e)}`, e, operationId);
    }
  }

  const client: WebsterClient = {
    config: { ...config, baseUrl },
    async call(operationId, ...args) {
      const init = args[0] as Record<string, unknown> | undefined;
      const res = await send(operationId, init);
      if (!res.ok) {
        const err = await apiErrorFromResponse(res, operationId);
        if (err.status === 401) config.onUnauthenticated?.(err);
        throw err;
      }
      if (res.status === 204 || res.status === 205) return undefined as never;
      const ct = res.headers.get('content-type') ?? '';
      if (/^application\/(.+\+)?json/i.test(ct)) {
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as never;
      }
      return res as never;
    },
    async fetchRaw(operationId, ...args) {
      return send(operationId, args[0] as Record<string, unknown> | undefined);
    },
    url(operationId, ...args) {
      const info = OPERATIONS[operationId] as OperationInfo;
      return resolveUrl(info, args[0] as Record<string, unknown> | undefined);
    },
    buildRequest(operationId, ...args) {
      return buildRequest(operationId, args[0] as Record<string, unknown> | undefined);
    },
    withAuth(next) {
      return createClient({ ...config, auth: next });
    },
  };
  return client;
}
