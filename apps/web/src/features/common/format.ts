/** Relative time ("3m", "2h", "5d", or a date). Client-side only (uses the viewer's clock and locale). */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d > 300 ? 'numeric' : undefined });
}

export function compact(n: number | null | undefined): string {
  if (n === null || n === undefined) return '–';
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function money(m: { amount: number; currency: string } | null | undefined): string {
  if (!m) return '';
  if (m.amount === 0) return 'Free';
  const digits = ['KRW', 'JPY'].includes(m.currency) ? 0 : 2;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: m.currency }).format(m.amount / 10 ** digits);
}

/** In-app paths a canonical share URL may point at (share targets: site, page, story, profile, collection, listing). */
const LOCAL_PATH = /^\/(s|st|c|u|collections|marketplace)\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_.~-]*)*$|^\/@[a-z0-9_]{2,30}$/;

/**
 * In-app path of a canonical share URL (`https://host/s/…` → `/s/…`, `/u/<id>`, `/collections/<id>`,
 * `/marketplace/<id>`). Only same-origin URLs are reduced to a path (`origin` defaults to the current page's origin in
 * the browser); any other URL is returned unchanged and is never treated as local.
 */
export function localPath(url: string, origin?: string): string {
  try {
    const base = origin ?? (typeof window !== 'undefined' ? window.location.origin : undefined);
    const u = new URL(url, base);
    if (base && u.origin !== new URL(base).origin) return url;
    return LOCAL_PATH.test(u.pathname) ? u.pathname + u.search : url;
  } catch {
    return url;
  }
}

/** Long calendar date in the viewer's locale ("December 13, 2026"). */
export function longDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

/** Human size of a byte count ("1.2 MB"). */
export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`;
}
