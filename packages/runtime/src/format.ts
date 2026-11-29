/**
 * Deterministic locale formatting (language.md §10.3, ADR-0106, ADR-0401).
 *
 * Number formatting is implemented entirely in this module with decimal-string arithmetic (no `Intl`), so every
 * platform produces byte-identical text. Date formatting uses the same fixed patterns; the only platform service used
 * is the time-zone offset lookup for the viewer's IANA zone (`Intl.DateTimeFormat#formatToParts`, numeric fields only).
 * When `Intl` is unavailable or rejects the zone, UTC is used (documented fallback).
 */

export type FormatLang = 'ko' | 'en';

/** Site `lang` (BCP 47) → supported language subtag; others fall back to `en`. */
export function formatLang(tag: string): FormatLang {
  return /^ko(?:-|$)/i.test(tag) ? 'ko' : 'en';
}

/* ------------------------------------------------------------------------- */
/* Decimal string arithmetic                                                 */
/* ------------------------------------------------------------------------- */

/** Absolute value of a finite number as a plain decimal string without exponent ("0.0000001", "1000000000000000000000"). */
export function plainDecimal(x: number): string {
  const s = String(Math.abs(x));
  const m = /^(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const intPart = m[1]!;
  const frac = m[2] ?? '';
  const exp = Number(m[3]);
  const digits = intPart + frac;
  const point = intPart.length + exp;
  if (point <= 0) return `0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + '0'.repeat(point - digits.length);
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** Round a non-negative decimal string half away from zero to `digits` fraction digits. Returns [int, frac]. */
function roundDecimal(dec: string, digits: number): [string, string] {
  const [ip = '0', fp = ''] = dec.split('.');
  if (fp.length <= digits) return [ip, fp.padEnd(digits, '0')];
  const keep = ip + fp.slice(0, digits);
  const next = fp.charCodeAt(digits) - 48;
  let res = keep;
  if (next >= 5) {
    // increment the digit string `keep`
    const arr = keep.split('');
    let i = arr.length - 1;
    for (; i >= 0; i--) {
      if (arr[i] === '9') arr[i] = '0';
      else {
        arr[i] = String.fromCharCode(arr[i]!.charCodeAt(0) + 1);
        break;
      }
    }
    res = (i < 0 ? '1' : '') + arr.join('');
  }
  const intLen = res.length - digits;
  return [res.slice(0, intLen).replace(/^0+(?=\d)/, '') || '0', res.slice(intLen)];
}

function group(intDigits: string): string {
  let out = '';
  for (let i = 0; i < intDigits.length; i++) {
    if (i > 0 && (intDigits.length - i) % 3 === 0) out += ',';
    out += intDigits[i];
  }
  return out;
}

/** Format |x| with grouping, `maxFrac` fraction digits (trailing zeros removed unless `fixed`). */
function decimalText(x: number, maxFrac: number, fixed = false): string {
  const [ip, fp] = roundDecimal(plainDecimal(x), maxFrac);
  const frac = fixed ? fp : fp.replace(/0+$/, '');
  return group(ip) + (frac ? `.${frac}` : '');
}

/** Round half away from zero (used by builtins round/format). */
export function roundHalfAway(x: number, digits = 0): number {
  if (!Number.isFinite(x)) return x;
  const [ip, fp] = roundDecimal(plainDecimal(x), Math.max(0, Math.min(100, digits)));
  const v = Number(fp ? `${ip}.${fp}` : ip);
  return x < 0 ? -v : v;
}

const COMPACT: Record<FormatLang, Array<[number, string]>> = {
  ko: [
    [1e12, '조'],
    [1e8, '억'],
    [1e4, '만'],
  ],
  en: [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ],
};

const CURRENCY: Record<string, { symbol: string; digits: number }> = {
  KRW: { symbol: '₩', digits: 0 },
  JPY: { symbol: '¥', digits: 0 },
  USD: { symbol: '$', digits: 2 },
  EUR: { symbol: '€', digits: 2 },
  GBP: { symbol: '£', digits: 2 },
};

export type NumberStyle = 'decimal' | 'compact' | 'percent' | 'currency';

/** `format_number` (language.md §10.3). `x` is in major units for `currency`. */
export function formatNumber(x: number, style: NumberStyle, currency: string, lang: FormatLang): string {
  if (!Number.isFinite(x)) return '';
  const neg = x < 0;
  const sign = (body: string): string => (neg && /[1-9]/.test(body) ? `-${body}` : body);
  switch (style) {
    case 'decimal':
      return sign(decimalText(x, 3));
    case 'percent':
      return sign(`${decimalText(x * 100, 1)}%`);
    case 'currency': {
      const code = currency.toUpperCase();
      const c = CURRENCY[code];
      if (c) return sign(c.symbol + decimalText(x, c.digits, true));
      return sign(`${code} ${decimalText(x, 2, true)}`);
    }
    case 'compact': {
      const a = Math.abs(x);
      const units = COMPACT[lang];
      for (let i = 0; i < units.length; i++) {
        const [base, suffix] = units[i]!;
        if (a >= base) {
          const [ip, fp] = roundDecimal(plainDecimal(a / base), 1);
          // Promote when rounding reaches the next unit (e.g. 9999.95만 -> 1억).
          const prev = units[i - 1];
          if (prev && Number(ip) * base >= prev[0]) return sign(`1${prev[1]}`);
          const frac = fp.replace(/0+$/, '');
          return sign(group(ip) + (frac ? `.${frac}` : '') + suffix);
        }
      }
      // Below the smallest unit: decimal, but rounding up into the unit is promoted too.
      const smallest = units[units.length - 1]!;
      const [ip] = roundDecimal(plainDecimal(a), 3);
      if (Number(ip) >= smallest[0]) return sign(`1${smallest[1]}`);
      return sign(decimalText(a, 3));
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Dates                                                                     */
/* ------------------------------------------------------------------------- */

export type DateStyle = 'date' | 'time' | 'datetime' | 'month_day' | 'relative' | 'iso';

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** Parse an ISO 8601 date or date-time. A missing zone means UTC. Returns epoch ms, or undefined when malformed. */
export function parseIsoDate(s: string): number | undefined {
  const m = ISO_RE.exec(s.trim());
  if (!m) return undefined;
  const [, y, mo, d, h = '0', mi = '0', se = '0', frac = '', zone] = m;
  const Y = Number(y);
  const M = Number(mo);
  const D = Number(d);
  const H = Number(h);
  const MI = Number(mi);
  const S = Number(se);
  if (M < 1 || M > 12 || D < 1 || D > daysInMonth(Y, M) || H > 23 || MI > 59 || S > 60) return undefined;
  const ms = frac ? Math.floor(Number(`0.${frac}`) * 1000) : 0;
  let t = Date.UTC(Y, M - 1, D, H, MI, S, ms);
  if (zone && zone !== 'Z') {
    const zm = /^([+-])(\d{2}):?(\d{2})$/.exec(zone)!;
    const off = (Number(zm[2]) * 60 + Number(zm[3])) * 60_000;
    t -= zm[1] === '+' ? off : -off;
  }
  return Number.isFinite(t) ? t : undefined;
}

function daysInMonth(y: number, m: number): number {
  return [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

interface IntlLike {
  DateTimeFormat: new (locale: string, opts: Record<string, unknown>) => { formatToParts(d: Date): Array<{ type: string; value: string }> };
}

const tzCache = new Map<string, ((t: number) => number) | null>();

/** Offset (ms) of `timeZone` at instant `t`; 0 (UTC) when Intl is unavailable or the zone is unknown. */
export function timeZoneOffset(timeZone: string, t: number): number {
  if (!timeZone || timeZone === 'UTC' || timeZone === 'Etc/UTC') return 0;
  let fn = tzCache.get(timeZone);
  if (fn === undefined) {
    fn = null;
    try {
      const I = (globalThis as { Intl?: IntlLike }).Intl;
      if (I && typeof I.DateTimeFormat === 'function') {
        const f = new I.DateTimeFormat('en-US', {
          timeZone,
          hourCycle: 'h23',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        fn = (at: number) => {
          const parts: Record<string, number> = {};
          for (const p of f.formatToParts(new Date(at))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
          const hour = parts.hour === 24 ? 0 : parts.hour!;
          const local = Date.UTC(parts.year!, parts.month! - 1, parts.day!, hour, parts.minute!, parts.second!);
          return local - Math.floor(at / 1000) * 1000;
        };
        fn(0); // probe: throws for unsupported environments
      }
    } catch {
      fn = null;
    }
    tzCache.set(timeZone, fn);
  }
  if (!fn) return 0;
  try {
    return fn(t);
  } catch {
    return 0;
  }
}

interface LocalParts {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

function localParts(t: number, timeZone: string): LocalParts {
  const d = new Date(t + timeZoneOffset(timeZone, t));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() };
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));

function dateText(p: LocalParts, lang: FormatLang): string {
  return lang === 'ko' ? `${p.y}년 ${p.m}월 ${p.d}일` : `${MONTHS_EN[p.m - 1]} ${p.d}, ${p.y}`;
}
function timeText(p: LocalParts, lang: FormatLang): string {
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  if (lang === 'ko') return `${p.h < 12 ? '오전' : '오후'} ${h12}:${pad2(p.mi)}`;
  return `${h12}:${pad2(p.mi)} ${p.h < 12 ? 'AM' : 'PM'}`;
}

/** `format_date` (language.md §10.3). */
export function formatDate(t: number, style: DateStyle, lang: FormatLang, timeZone: string, now: number): string {
  switch (style) {
    case 'iso': {
      const d = new Date(t);
      return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}Z`;
    }
    case 'date':
      return dateText(localParts(t, timeZone), lang);
    case 'time':
      return timeText(localParts(t, timeZone), lang);
    case 'datetime': {
      const p = localParts(t, timeZone);
      return `${dateText(p, lang)} ${timeText(p, lang)}`;
    }
    case 'month_day': {
      const p = localParts(t, timeZone);
      return lang === 'ko' ? `${p.m}월 ${p.d}일` : `${MONTHS_EN[p.m - 1]} ${p.d}`;
    }
    case 'relative': {
      const diff = now - t;
      const a = Math.abs(diff);
      const past = diff >= 0;
      if (a < 60_000) return lang === 'ko' ? '방금' : 'just now';
      const rel = (n: number, ko: string, en: string): string =>
        lang === 'ko' ? `${n}${ko} ${past ? '전' : '후'}` : past ? `${n} ${en} ago` : `in ${n} ${en}`;
      if (a < 3_600_000) return rel(Math.floor(a / 60_000), '분', 'min');
      if (a < 86_400_000) return rel(Math.floor(a / 3_600_000), '시간', 'h');
      if (a < 7 * 86_400_000) return rel(Math.floor(a / 86_400_000), '일', 'd');
      return dateText(localParts(t, timeZone), lang);
    }
  }
}

/** `today()`: viewer-local `YYYY-MM-DD`. */
export function todayText(now: number, timeZone: string): string {
  const p = localParts(now, timeZone);
  return `${String(p.y).padStart(4, '0')}-${pad2(p.m)}-${pad2(p.d)}`;
}

/* ------------------------------------------------------------------------- */
/* Countdown (component Countdown, shared by both renderers)                 */
/* ------------------------------------------------------------------------- */

export type CountdownFormat = 'dhms' | 'hms' | 'ms' | 'days';

/** Remaining-time text for `Countdown(format:)`. Returns `done: true` when the target is reached. */
export function countdownText(target: number, now: number, format: CountdownFormat, lang: FormatLang): { text: string; done: boolean; a11y: string } {
  let rem = Math.max(0, Math.floor((target - now) / 1000));
  const done = target - now <= 0;
  const days = Math.floor(rem / 86400);
  if (format === 'days') {
    const d = Math.ceil(Math.max(0, target - now) / 86_400_000);
    const text = lang === 'ko' ? `${d}일` : `${d} ${d === 1 ? 'day' : 'days'}`;
    return { text, done, a11y: text };
  }
  if (format === 'dhms') rem -= days * 86400;
  const hours = Math.floor(rem / 3600);
  if (format === 'ms') {
    const mins = Math.floor(rem / 60);
    const secs = rem % 60;
    const text = `${pad2(mins)}:${pad2(secs)}`;
    return { text, done, a11y: lang === 'ko' ? `${mins}분 ${secs}초` : `${mins} min ${secs} s` };
  }
  rem -= hours * 3600;
  const mins = Math.floor(rem / 60);
  const secs = rem % 60;
  const hms = `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}`;
  const text = format === 'dhms' ? `${days}${lang === 'ko' ? '일' : 'd'} ${hms}` : hms;
  const a11y =
    lang === 'ko'
      ? `${format === 'dhms' ? `${days}일 ` : ''}${hours}시간 ${mins}분`
      : `${format === 'dhms' ? `${days} d ` : ''}${hours} h ${mins} min`;
  return { text, done, a11y };
}
