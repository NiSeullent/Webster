/**
 * URL policy (runtime.md §7.5 R-7.4/R-7.5, language.md §12.3).
 *
 * Parsing follows the WHATWG URL rules that matter for safety (scheme lower-casing, `\` treated as `/` in special
 * schemes, missing slashes after `http:`, userinfo detection, host lower-casing) without depending on a platform
 * `URL` implementation, so Web, Hermes and Node agree.
 */

export const ALLOWED_SCHEMES = ['https', 'http', 'mailto', 'tel', 'webster'] as const;
export type AllowedScheme = (typeof ALLOWED_SCHEMES)[number];
export const MAX_URL_LENGTH = 2048;

export type UrlCheck =
  | { ok: true; url: string; scheme: AllowedScheme; external: boolean; host?: string }
  | { ok: false; reason: 'scheme' | 'length' | 'userinfo' | 'malformed' | 'https_required' };

export interface UrlPolicyOptions {
  /** WEBSTER origins (`https://webster.example`), the first is the primary origin used for `webster:` URLs. */
  websterOrigins: readonly string[];
}

function normOrigin(o: string): string {
  return o.replace(/\/+$/, '').toLowerCase();
}

/** Validate and normalise a URL per R-7.4. */
export function checkUrl(input: string, opts: UrlPolicyOptions): UrlCheck {
  if (typeof input !== 'string') return { ok: false, reason: 'malformed' };
  // WHATWG strips leading/trailing C0 control or space; tabs/newlines inside are removed. We are stricter: reject.
  const raw = input.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');
  if (raw.length === 0) return { ok: false, reason: 'malformed' };
  if (raw.length > MAX_URL_LENGTH) return { ok: false, reason: 'length' };
  if (/[\u0000-\u001f\u007f\s]/.test(raw)) return { ok: false, reason: 'malformed' };
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/s.exec(raw);
  if (!m) return { ok: false, reason: 'malformed' }; // relative URLs are not allowed
  const scheme = m[1]!.toLowerCase() as AllowedScheme;
  const rest = m[2]!;
  if (!(ALLOWED_SCHEMES as readonly string[]).includes(scheme)) return { ok: false, reason: 'scheme' };
  const origins = opts.websterOrigins.map(normOrigin);

  if (scheme === 'http' || scheme === 'https') {
    const afterSlashes = rest.replace(/^[/\\]*/, '');
    const end = afterSlashes.search(/[/\\?#]/);
    const authority = end < 0 ? afterSlashes : afterSlashes.slice(0, end);
    let tail = end < 0 ? '' : afterSlashes.slice(end);
    if (authority.length === 0) return { ok: false, reason: 'malformed' };
    if (authority.includes('@')) return { ok: false, reason: 'userinfo' };
    const hm = /^(\[[0-9A-Fa-f:.]+\]|[^:]+)(?::(\d{0,5}))?$/.exec(authority);
    if (!hm) return { ok: false, reason: 'malformed' };
    let host = hm[1]!.toLowerCase().replace(/\.$/, '');
    if (!/^(\[[0-9a-f:.]+\]|[^\s%<>^`{|}"]+)$/u.test(host) || host.length === 0) return { ok: false, reason: 'malformed' };
    const port = hm[2];
    // Backslashes in the path of a special URL are path separators (WHATWG).
    const qi = tail.search(/[?#]/);
    let path = removeDotSegments((qi < 0 ? tail : tail.slice(0, qi)).replace(/\\/g, '/'));
    const defaultPort = scheme === 'https' ? '443' : '80';
    const portPart = port && port !== defaultPort ? `:${port}` : '';
    const origin = `${scheme}://${host}${portPart}`;
    const external = !origins.includes(origin);
    // An on-site path must never read as protocol-relative (`//host`) when used as a relative link (ADR-0831).
    if (!external) path = path.replace(/^\/+/, '/');
    tail = path + (qi < 0 ? '' : tail.slice(qi));
    const url = `${scheme}://${host}${portPart}${tail || '/'}`;
    return { ok: true, url, scheme: scheme as AllowedScheme, external, host };
  }
  if (scheme === 'webster') {
    // `webster:/s/sit_…` resolves against the primary WEBSTER origin.
    const raw = rest.replace(/\\/g, '/');
    if (!raw.startsWith('/') || raw.startsWith('//')) return { ok: false, reason: 'malformed' };
    // Resolve dot segments before the check: `/.//host` and `/a/..//host` normalise to `//host` (ADR-0831).
    const qi = raw.search(/[?#]/);
    const pathOnly = removeDotSegments(qi < 0 ? raw : raw.slice(0, qi));
    if (pathOnly.startsWith('//')) return { ok: false, reason: 'malformed' };
    const path = pathOnly + (qi < 0 ? '' : raw.slice(qi));
    const primary = origins[0];
    if (!primary) return { ok: true, url: `webster:${path}`, scheme, external: false };
    return { ok: true, url: `${primary}${path}`, scheme, external: false };
  }
  if (scheme === 'mailto') {
    if (rest.length === 0 || rest.startsWith('//')) return { ok: false, reason: 'malformed' };
    return { ok: true, url: `mailto:${rest}`, scheme, external: true };
  }
  // tel:
  if (!/^\+?[0-9A-Za-z().\-;=,*#%]+$/.test(rest)) return { ok: false, reason: 'malformed' };
  return { ok: true, url: `tel:${rest}`, scheme, external: true };
}

const SINGLE_DOT = /^(?:\.|%2e)$/i;
const DOUBLE_DOT = /^(?:\.|%2e){2}$/i;

/** WHATWG dot-segment removal for an absolute path (`.`, `..` and their `%2e` spellings), as browsers apply it. */
function removeDotSegments(path: string): string {
  if (!path.startsWith('/')) return path;
  const segs = path.slice(1).split('/');
  const out: string[] = [];
  segs.forEach((seg, i) => {
    const last = i === segs.length - 1;
    if (DOUBLE_DOT.test(seg)) {
      out.pop();
      if (last) out.push('');
    } else if (SINGLE_DOT.test(seg)) {
      if (last) out.push('');
    } else out.push(seg);
  });
  return `/${out.join('/')}`;
}

/** `share url e`: only https URLs (R-7.4, language.md §7.3). */
export function checkShareUrl(input: string, opts: UrlPolicyOptions): UrlCheck {
  const r = checkUrl(input, opts);
  if (!r.ok) return r;
  if (r.scheme !== 'https' && r.scheme !== 'webster') return { ok: false, reason: 'https_required' };
  return r;
}

/**
 * Link-shim rewrite for `<a href>` on the web (R-10.7): internal URLs stay, external ones become
 * `https://<primary>/l?u=<encoded>`. Returns undefined when no primary origin is configured.
 */
export function linkShimHref(check: UrlCheck & { ok: true }, opts: UrlPolicyOptions): string | undefined {
  if (!check.external) return check.url;
  const primary = opts.websterOrigins[0];
  if (!primary) return undefined;
  return `${normOrigin(primary)}/l?u=${encodeURIComponent(check.url)}`;
}

/** Registrable-domain display helper for interstitials: lower-cased host without `www.`. */
export function displayHost(check: UrlCheck & { ok: true }): string {
  return (check.host ?? check.url).replace(/^www\./, '');
}
