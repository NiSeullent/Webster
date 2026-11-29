/**
 * Content-Security-Policy of every web document (A10 S2, ADR-0827).
 *
 * Scripts: a per-response nonce + 'strict-dynamic' — Next applies the nonce to its own scripts (it reads it from the
 * request's `content-security-policy` header that `src/proxy.ts` sets), chunks loaded by those scripts inherit trust,
 * and nothing else runs: no 'unsafe-inline', no 'unsafe-eval' (development builds add 'unsafe-eval' for React's dev
 * tooling only). User sites are rendered by `@webster/renderer-web`, which never emits <script> or inline event
 * handlers, so they need no script exception at all.
 *
 * Styles keep 'unsafe-inline': the site renderer and the service UI use inline style attributes (typed values only,
 * renderer R-10.5); CSS cannot run script.
 *
 * Media: assets are served by `/v1/media/{id}/content`, which redirects to object storage / the media CDN. Their
 * origins come from WEBSTER_MEDIA_ORIGINS (space- or comma-separated); without it any https: origin is allowed (and
 * http: when the web app itself runs on http, i.e. local development).
 */
export interface CspOptions {
  nonce: string;
  /** `/embed/*` may be framed by any site; everything else refuses framing. */
  embed: boolean;
  /** `next dev` (React dev tooling needs eval). */
  dev: boolean;
  publicOrigin: string;
  mediaOrigins?: string;
}

function wsOrigin(origin: string): string | null {
  try {
    const u = new URL(origin);
    return `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`;
  } catch {
    return null;
  }
}

export function mediaSources(publicOrigin: string, configured: string | undefined): string[] {
  const list = (configured ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => /^https?:\/\/[^\s'";]+$/.test(s));
  if (list.length) return list;
  return publicOrigin.startsWith('https:') ? ['https:'] : ['https:', 'http:'];
}

export function contentSecurityPolicy(o: CspOptions): string {
  const media = mediaSources(o.publicOrigin, o.mediaOrigins);
  const ws = wsOrigin(o.publicOrigin);
  const https = o.publicOrigin.startsWith('https:');
  const d: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", `'nonce-${o.nonce}'`, "'strict-dynamic'", ...(o.dev ? ["'unsafe-eval'"] : [])]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:', ...media]],
    ['media-src', ["'self'", 'blob:', ...media]],
    ['font-src', ["'self'", 'data:', ...media]],
    ['connect-src', ["'self'", ...(ws ? [ws] : []), ...(o.dev ? ['ws:'] : [])]],
    ['worker-src', ["'self'", 'blob:']],
    ['manifest-src', ["'self'"]],
    ['frame-src', ["'none'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', o.embed ? ['*'] : ["'none'"]],
  ];
  if (https) d.push(['upgrade-insecure-requests', []]);
  return d.map(([k, v]) => (v.length ? `${k} ${v.join(' ')}` : k)).join('; ');
}

/** 128-bit base64 nonce (Web Crypto: works in the Node and Edge proxy runtimes). */
export function newNonce(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

/** HSTS for HTTPS deployments (the reverse proxy sets it too; this covers deployments without it). */
export const HSTS = 'max-age=31536000; includeSubDomains';
