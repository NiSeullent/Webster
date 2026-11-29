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

/** In-app path of a canonical share URL (`https://host/s/…` → `/s/…`); other URLs unchanged. */
export function localPath(url: string): string {
  try {
    const u = new URL(url);
    return /^\/(s|st|c|@)/.test(u.pathname) ? u.pathname + u.search : url;
  } catch {
    return url;
  }
}
