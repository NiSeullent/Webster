/**
 * OpenAPI-validating HTTP stub server (Node only) for SDK, web and mobile tests.
 *
 * Every request is matched to an operation of docs/api/openapi.yaml and validated (path, query, headers, JSON or
 * multipart body, CSRF rules of ADR-0304). Handler responses are validated against the documented response schema.
 * Any mismatch is recorded in `violations` (tests assert it stays empty) and answered with 400 (request) or 500
 * (response), so contract drift fails loudly. Operations without a handler answer `501 not_implemented`, like a
 * server module that is not built yet. `GET /__stub/violations` returns `{ violations, requests }` for out-of-process
 * test runners.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { defaultSpecPath } from './spec-path.js';
import { OPERATIONS, type OperationId, type OperationInfo } from '../generated/operations.js';

export interface StubRequest {
  operationId: OperationId;
  method: string;
  /** Raw path + query as received. */
  url: string;
  pathParams: Record<string, string>;
  query: Record<string, unknown>;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  /** Parsed JSON body, multipart fields (files as `{ filename, type, size }`), or undefined. */
  body: unknown;
  /** `bearer` / `cookie` / `none`: which credential the request carried (bearer wins, ADR-0304). */
  authMode: 'bearer' | 'cookie' | 'none';
  /** Token from `Authorization: Bearer` or the `wst` cookie. */
  token: string | null;
}

export interface StubResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string | string[]>;
  /** Skip response-schema validation (e.g. deliberately malformed bodies). */
  skipValidation?: boolean;
}

export type StubHandler = (req: StubRequest) => StubResponse | Promise<StubResponse>;

export interface StubServerOptions {
  handlers?: Partial<Record<OperationId, StubHandler>>;
  /** Called for operations without a handler. Default: 501 `not_implemented`. */
  fallback?: StubHandler;
  /** Absolute path of openapi.yaml. Default: the repository's docs/api/openapi.yaml. */
  specPath?: string;
  /** Validate handler responses against the spec (default true). */
  validateResponses?: boolean;
  /** Enforce ADR-0304 for cookie-authenticated unsafe requests (default true). */
  csrf?: boolean;
  /** Origins accepted for cookie-authenticated unsafe requests. Default: any origin (only the header is checked). */
  allowedOrigins?: string[];
  port?: number;
  host?: string;
  /** Log every request to stderr. */
  log?: boolean;
}

export interface StubServer {
  readonly url: string;
  readonly port: number;
  readonly requests: StubRequest[];
  /** Contract violations (request or response). */
  readonly violations: string[];
  setHandler(op: OperationId, handler: StubHandler | undefined): void;
  reset(): void;
  close(): Promise<void>;
  /** The underlying node server (attach WebSocket upgrades, etc.). */
  readonly server: Server;
}

type AnySchema = Record<string, unknown>;
type Validator = ((data: unknown) => boolean) & { errors?: Array<{ instancePath: string; message?: string; keyword: string }> | null };

export function errorBody(code: string, message: string, details: Record<string, unknown> = {}) {
  return { error: { code, message, details } };
}

export interface SpecValidator {
  doc: AnySchema;
  /** Validator for a JSON pointer into the document (e.g. `/components/schemas/Me`). */
  validatorAt(pointer: string): Validator;
  /** Validates `data` against a component schema; returns error strings (empty when valid). */
  check(schemaName: string, data: unknown): string[];
}

/** Ajv (draft 2020-12) over the whole OpenAPI document, so `$ref`s resolve. */
export async function createSpecValidator(specPath = defaultSpecPath()): Promise<SpecValidator> {
  const { parse } = await import('yaml');
  const { Ajv2020 } = (await import('ajv/dist/2020.js')) as unknown as { Ajv2020: new (o: unknown) => AjvLike };
  const addFormats = ((await import('ajv-formats')) as unknown as { default: (a: AjvLike) => void }).default;
  const doc = parse(readFileSync(specPath, 'utf8')) as AnySchema;
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: true, discriminator: false });
  addFormats(ajv);
  for (const f of ['password', 'int64', 'int32', 'binary', 'byte', 'float', 'double']) {
    try {
      ajv.addFormat(f, true);
    } catch {
      /* already defined */
    }
  }
  ajv.addSchema(doc, 'openapi.json');
  const cache = new Map<string, Validator>();
  const validatorAt = (pointer: string): Validator => {
    let v = cache.get(pointer);
    if (!v) {
      v = ajv.compile({ $ref: `openapi.json#${pointer}` }) as Validator;
      cache.set(pointer, v);
    }
    return v;
  };
  return {
    doc,
    validatorAt,
    check(name, data) {
      const v = validatorAt(`/components/schemas/${name}`);
      return v(data) ? [] : (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? e.keyword}`);
    },
  };
}

interface Route {
  info: OperationInfo;
  regex: RegExp;
  names: string[];
  literalSegments: number;
}

export async function startStubServer(options: StubServerOptions = {}): Promise<StubServer> {
  const { doc, validatorAt } = await createSpecValidator(options.specPath);
  const handlers = new Map<OperationId, StubHandler>(Object.entries(options.handlers ?? {}) as [OperationId, StubHandler][]);
  const requests: StubRequest[] = [];
  const violations: string[] = [];
  const validateResponses = options.validateResponses ?? true;
  const csrf = options.csrf ?? true;

  const routes: Route[] = (Object.values(OPERATIONS) as OperationInfo[]).map((info) => {
    const names: string[] = [];
    const segs = info.path.split('/');
    const re = segs
      .map((s) => {
        const m = /^\{(.+)\}$/.exec(s);
        if (m) {
          names.push(m[1]!);
          return '([^/]+)';
        }
        return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    return { info, regex: new RegExp(`^${re}$`), names, literalSegments: segs.length - names.length };
  });

  function pointerOf(...parts: string[]): string {
    return '/' + parts.map((p) => p.replace(/~/g, '~0').replace(/\//g, '~1')).join('/');
  }

  function resolve(x: unknown): AnySchema {
    let cur = x as AnySchema;
    let guard = 0;
    while (cur && typeof cur.$ref === 'string' && guard++ < 20) {
      const parts = (cur.$ref as string).replace(/^#\//, '').split('/');
      cur = parts.reduce<unknown>((acc, k) => (acc as AnySchema)?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], doc) as AnySchema;
    }
    return cur;
  }

  function describe(v: Validator): string {
    return (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? e.keyword}`).join('; ');
  }

  function coerce(value: string, schema: AnySchema): unknown {
    const s = resolve(schema);
    const t = s?.type;
    const types = Array.isArray(t) ? t : [t];
    if (types.includes('integer') || types.includes('number')) {
      const n = Number(value);
      return value.trim() !== '' && !Number.isNaN(n) ? n : value;
    }
    if (types.includes('boolean')) return value === 'true' ? true : value === 'false' ? false : value;
    return value;
  }

  async function readBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  }

  function send(res: ServerResponse, r: StubResponse) {
    const headers: Record<string, string | string[]> = { ...(r.headers ?? {}) };
    let payload: string | Buffer | undefined;
    if (r.body !== undefined && r.status !== 204) {
      if (typeof r.body === 'string' || Buffer.isBuffer(r.body)) payload = r.body as string | Buffer;
      else {
        payload = JSON.stringify(r.body);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json; charset=utf-8';
      }
    }
    res.writeHead(r.status, headers);
    res.end(payload);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://stub.local');
    const method = (req.method ?? 'GET').toLowerCase();
    if (url.pathname === '/__stub/violations' && method === 'get') {
      // Introspection for out-of-process tests (not an API route).
      send(res, { status: 200, body: { violations, requests: requests.length } });
      return;
    }
    if (method === 'options') {
      res.writeHead(204, {
        'access-control-allow-origin': req.headers.origin ?? '*',
        'access-control-allow-credentials': 'true',
        'access-control-allow-headers': 'content-type, x-webster-csrf, idempotency-key, authorization',
        'access-control-allow-methods': 'GET, PUT, POST, PATCH, DELETE',
      });
      res.end();
      return;
    }
    const candidates = routes
      .filter((r) => r.info.method === method)
      .map((r) => ({ r, m: r.regex.exec(url.pathname) }))
      .filter((x) => x.m)
      .sort((a, b) => b.r.literalSegments - a.r.literalSegments);
    const hit = candidates[0];
    if (!hit) {
      violations.push(`${method.toUpperCase()} ${url.pathname}: no such operation in openapi.yaml`);
      send(res, { status: 404, body: errorBody('not_found', 'no such operation') });
      return;
    }
    const { info } = hit.r;
    const opPointer = ['paths', info.path, info.method];
    const op = resolve((doc.paths as AnySchema)[info.path] as AnySchema)[info.method] as AnySchema;
    const issues: string[] = [];

    const pathParams: Record<string, string> = {};
    hit.r.names.forEach((n, i) => {
      try {
        pathParams[n] = decodeURIComponent(hit.m![i + 1]!);
      } catch {
        issues.push(`path.${n}: bad percent-encoding`);
      }
    });

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k.toLowerCase()] = v;
    const cookies: Record<string, string> = {};
    for (const part of (headers.cookie ?? '').split(/;\s*/)) {
      const i = part.indexOf('=');
      if (i > 0) cookies[part.slice(0, i)] = decodeURIComponent(part.slice(i + 1));
    }

    // parameters
    const pathItem = (doc.paths as AnySchema)[info.path] as AnySchema;
    const params: Array<{ raw: unknown; ptr: string }> = [
      ...((pathItem.parameters as unknown[]) ?? []).map((raw, i) => ({ raw, ptr: pointerOf('paths', info.path, 'parameters', String(i)) })),
      ...((op.parameters as unknown[]) ?? []).map((raw, i) => ({ raw, ptr: pointerOf(...opPointer, 'parameters', String(i)) })),
    ];
    const query: Record<string, unknown> = {};
    const declaredQuery = new Set<string>();
    params.forEach(({ raw, ptr: rawPtr }) => {
      const p = resolve(raw);
      const where = p.in as string;
      const name = p.name as string;
      const schema = p.schema as AnySchema | undefined;
      let value: unknown;
      if (where === 'path') value = pathParams[name];
      else if (where === 'query') {
        declaredQuery.add(name);
        const all = url.searchParams.getAll(name);
        const s = schema ? resolve(schema) : undefined;
        if (all.length === 0) value = undefined;
        else if (s?.type === 'array') value = all.map((x) => coerce(x, (s.items as AnySchema) ?? {}));
        else value = schema ? coerce(all[0]!, schema) : all[0];
        if (value !== undefined) query[name] = value;
      } else if (where === 'header') value = headers[name.toLowerCase()];
      else if (where === 'cookie') value = cookies[name];
      if (value === undefined) {
        if (p.required) issues.push(`${where}.${name}: required`);
        return;
      }
      if (schema && name !== 'Sec-WebSocket-Protocol') {
        // Validate through the document so $refs inside parameter schemas resolve.
        const ptr = typeof raw === 'object' && raw && '$ref' in (raw as AnySchema)
          ? `${String((raw as AnySchema).$ref).replace(/^#/, '')}/schema`
          : `${rawPtr}/schema`;
        const validator = validatorAt(ptr);
        if (!validator(value)) issues.push(`${where}.${name}: ${describe(validator)}`);
      }
    });
    for (const k of new Set(url.searchParams.keys())) if (!declaredQuery.has(k)) issues.push(`query.${k}: not declared`);

    // auth + CSRF (ADR-0304)
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? '')?.[1] ?? null;
    const authMode: StubRequest['authMode'] = bearer ? 'bearer' : cookies.wst ? 'cookie' : 'none';
    const token = bearer ?? cookies.wst ?? null;
    if (csrf && authMode === 'cookie' && !['get', 'head', 'options'].includes(method)) {
      const origin = headers.origin ?? (headers.referer ? new URL(headers.referer).origin : undefined);
      const originOk = !options.allowedOrigins || (origin !== undefined && options.allowedOrigins.includes(origin));
      if (headers['x-webster-csrf'] !== '1' || !originOk) {
        violations.push(`${info.operationId}: cookie-authenticated ${method.toUpperCase()} without X-Webster-CSRF: 1 / allowed Origin`);
        send(res, { status: 403, body: errorBody('csrf_failed', 'CSRF check failed') });
        return;
      }
    }

    // body
    const rawBody = await readBody(req);
    let body: unknown;
    const rb = op.requestBody ? resolve(op.requestBody) : undefined;
    const ct = (headers['content-type'] ?? '').toLowerCase();
    if (rawBody.length > 0) {
      if (!rb) issues.push('body: operation takes no request body');
      else if (ct.startsWith('application/json')) {
        try {
          body = JSON.parse(rawBody.toString('utf8'));
        } catch {
          issues.push('body: invalid JSON');
        }
        const content = (rb.content as AnySchema)?.['application/json'];
        if (!content) issues.push(`body: content-type ${ct} not accepted`);
        else if (body !== undefined) {
          const vv = op.requestBody && (op.requestBody as AnySchema).$ref
            ? validatorAt(`${String((op.requestBody as AnySchema).$ref).replace(/^#/, '')}/content/application~1json/schema`)
            : validatorAt(pointerOf(...opPointer, 'requestBody', 'content', 'application/json', 'schema'));
          if (!vv(body)) issues.push(`body: ${describe(vv)}`);
        }
      } else if (ct.startsWith('multipart/form-data')) {
        try {
          const fd = await new Request('http://stub.local/', { method: 'POST', headers: { 'content-type': headers['content-type']! }, body: new Uint8Array(rawBody) }).formData();
          const obj: Record<string, unknown> = {};
          const forSchema: Record<string, unknown> = {};
          for (const [k, v] of fd.entries()) {
            if (typeof v === 'string') {
              obj[k] = v;
              forSchema[k] = v;
            } else {
              obj[k] = { filename: (v as File).name, type: v.type, size: v.size };
              forSchema[k] = (v as File).name || 'blob';
            }
          }
          body = obj;
          if (!(rb.content as AnySchema)?.['multipart/form-data']) issues.push('body: multipart not accepted');
          else {
            const vv = validatorAt(pointerOf(...opPointer, 'requestBody', 'content', 'multipart/form-data', 'schema'));
            if (!vv(forSchema)) issues.push(`body: ${describe(vv)}`);
          }
        } catch (e) {
          issues.push(`body: invalid multipart (${(e as Error).message})`);
        }
      } else {
        body = rawBody;
      }
    } else if (rb?.required) {
      issues.push('body: required');
    }

    const sreq: StubRequest = { operationId: info.operationId as OperationId, method: method.toUpperCase(), url: req.url ?? '/', pathParams, query, headers, cookies, body, authMode, token };
    requests.push(sreq);
    if (options.log) process.stderr.write(`[stub] ${sreq.method} ${sreq.url} -> ${info.operationId}${issues.length ? ` INVALID ${issues.join(' | ')}` : ''}\n`);

    if (issues.length) {
      violations.push(`${info.operationId} request: ${issues.join(' | ')}`);
      send(res, { status: 400, body: errorBody('validation_failed', 'request does not match openapi.yaml', { issues: issues.map((m) => ({ path: m.split(':')[0]!, rule: 'openapi', message: m })) }) });
      return;
    }

    const handler = handlers.get(info.operationId as OperationId) ?? options.fallback;
    let out: StubResponse;
    try {
      out = handler ? await handler(sreq) : { status: 501, body: errorBody('not_implemented', `${info.operationId} is not implemented`), skipValidation: true };
    } catch (e) {
      out = { status: 500, body: errorBody('internal', (e as Error).message), skipValidation: true };
    }

    if (validateResponses && !out.skipValidation) {
      const responses = op.responses as AnySchema;
      const key = String(out.status) in responses ? String(out.status) : `${String(out.status)[0]}XX` in responses ? `${String(out.status)[0]}XX` : 'default' in responses ? 'default' : null;
      if (!key) {
        violations.push(`${info.operationId} response: status ${out.status} not documented`);
      } else {
        const r = responses[key] as AnySchema;
        const resolved = resolve(r);
        const json = (resolved.content as AnySchema | undefined)?.['application/json'];
        if (json && out.body !== undefined && typeof out.body !== 'string' && !Buffer.isBuffer(out.body)) {
          const ptr = r.$ref
            ? `${String(r.$ref).replace(/^#/, '')}/content/application~1json/schema`
            : pointerOf(...opPointer, 'responses', key, 'content', 'application/json', 'schema');
          const vv = validatorAt(ptr);
          if (!vv(out.body)) {
            violations.push(`${info.operationId} response ${out.status}: ${describe(vv)}`);
            send(res, { status: 500, body: errorBody('internal', `stub response does not match openapi.yaml: ${describe(vv)}`) });
            return;
          }
        }
      }
    }
    send(res, out);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      violations.push(`stub crashed: ${e.message}`);
      if (!res.headersSent) send(res, { status: 500, body: errorBody('internal', e.message) });
    });
  });
  await new Promise<void>((ok) => server.listen(options.port ?? 0, options.host ?? '127.0.0.1', ok));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    url: `http://${options.host ?? '127.0.0.1'}:${port}`,
    port,
    requests,
    violations,
    server,
    setHandler(op, h) {
      if (h) handlers.set(op, h);
      else handlers.delete(op);
    },
    reset() {
      requests.length = 0;
      violations.length = 0;
    },
    close() {
      return new Promise<void>((ok) => {
        server.closeAllConnections?.();
        server.close(() => ok());
      });
    },
  };
}

interface AjvLike {
  addSchema(schema: unknown, key: string): unknown;
  addFormat(name: string, f: unknown): unknown;
  compile(schema: object): unknown;
}
