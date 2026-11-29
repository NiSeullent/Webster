/**
 * Business-catalog sync: writes a business's products and services (with their real `prd_…` / `svc_…` ids) into a
 * site's source as a marked data-slot fill:
 *
 *   // webster:catalog products — generated from your business catalog; edits inside this block are replaced on sync.
 *   fill products = [
 *     { id: "prd_…", title: "…", price: 32000, currency: "KRW" },
 *   ]
 *   // webster:end products
 *
 * The block is replaced in place, or appended when the source has none. The same format is produced by the Go
 * seeder (server/internal/business/catalogsync.go); both are checked against test/fixtures/catalog-block.wview.
 * Values are rendered as Webster View literals (strings escaped per language.md L-21, so `{` never interpolates).
 */
import type { CatalogSlot } from './catalog.js';

export interface CatalogProduct {
  id: string;
  title: string;
  /** Minor units. */
  price: number;
  currency?: string | null;
  compareAt?: number | null;
  badge?: string | null;
  description?: string | null;
  soldOut?: boolean | null;
}

export interface CatalogService {
  id: string;
  title: string;
  minutes: number;
  /** Minor units; null = price on request. */
  price?: number | null;
  currency?: string | null;
  description?: string | null;
}

const MAX_TEXT = 200;

/** A Webster View string literal for `s` (single line, escaped, at most `max` code points). */
export function wvString(s: string, max = MAX_TEXT): string {
  let t = Array.from(s.replace(/\s+/g, ' ').trim()).slice(0, max).join('');
  t = t.replace(/[\\"{}]/g, (c) => '\\' + c);
  return `"${t}"`;
}

function int(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return String(Math.max(0, Math.trunc(n)));
}

function record(fields: Array<[string, string | undefined]>): string {
  return '{ ' + fields.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v}`).join(', ') + ' }';
}

function opt<T>(v: T | null | undefined, f: (x: T) => string): string | undefined {
  return v === null || v === undefined || v === '' ? undefined : f(v);
}

export function productLiteral(p: CatalogProduct): string {
  return record([
    ['id', wvString(p.id, 40)],
    ['title', wvString(p.title, 120)],
    ['price', int(p.price)],
    ['currency', wvString(p.currency || 'KRW', 3)],
    ['compareAt', opt(p.compareAt, int)],
    ['badge', opt(p.badge, (b) => wvString(b, 40))],
    ['description', opt(p.description, (d) => wvString(d))],
    ['soldOut', p.soldOut ? 'true' : undefined],
  ]);
}

export function serviceLiteral(s: CatalogService): string {
  return record([
    ['id', wvString(s.id, 40)],
    ['title', wvString(s.title, 120)],
    ['minutes', int(s.minutes)],
    ['price', opt(s.price, int)],
    ['currency', wvString(s.currency || 'KRW', 3)],
    ['description', opt(s.description, (d) => wvString(d))],
  ]);
}

const HEADER = (slot: CatalogSlot) =>
  `// webster:catalog ${slot} — generated from your business catalog; edits inside this block are replaced on sync.`;
const FOOTER = (slot: CatalogSlot) => `// webster:end ${slot}`;

/** The complete marked block for one slot. */
export function catalogBlock(slot: 'products', items: readonly CatalogProduct[]): string;
export function catalogBlock(slot: 'services', items: readonly CatalogService[]): string;
export function catalogBlock(slot: CatalogSlot, items: readonly (CatalogProduct | CatalogService)[]): string {
  const lit = (x: CatalogProduct | CatalogService) =>
    slot === 'products' ? productLiteral(x as CatalogProduct) : serviceLiteral(x as CatalogService);
  const body = items.length === 0 ? `fill ${slot} = []` : `fill ${slot} = [\n${items.map((x) => `  ${lit(x)},`).join('\n')}\n]`;
  // The blank line before the footer is what `wv fmt` produces for a trailing comment, so formatted sources round-trip.
  return `${HEADER(slot)}\n${body}\n\n${FOOTER(slot)}`;
}

function blockRe(slot: CatalogSlot): RegExp {
  return new RegExp(`^// webster:catalog ${slot}\\b[^\\n]*\\n[\\s\\S]*?^// webster:end ${slot}[^\\n]*$`, 'm');
}

/** Whether `source` has a marked catalog block for `slot`. */
export function hasCatalogBlock(source: string, slot: CatalogSlot): boolean {
  return blockRe(slot).test(source);
}

/** Catalog slots marked in `source` (in a starter: the template's catalog-synced data slots). */
export function catalogSlots(source: string): CatalogSlot[] {
  return (['products', 'services'] as const).filter((s) => hasCatalogBlock(source, s));
}

export interface SyncResult {
  source: string;
  changed: boolean;
  /** Slots whose block was appended because the source had none. */
  appended: CatalogSlot[];
}

/**
 * Replaces (or appends) the catalog blocks of the given slots. Slots that are `undefined` are left alone. Appending
 * is only correct for sites that use a template with that data slot; pass `append: false` to only replace.
 */
export function syncCatalog(
  source: string,
  data: { products?: readonly CatalogProduct[]; services?: readonly CatalogService[] },
  opts: { append?: boolean } = {},
): SyncResult {
  let out = source;
  const appended: CatalogSlot[] = [];
  const apply = (slot: CatalogSlot, block: string) => {
    const re = blockRe(slot);
    if (re.test(out)) out = out.replace(re, () => block);
    else if (opts.append !== false) {
      out = out.replace(/\s*$/, '') + '\n\n' + block + '\n';
      appended.push(slot);
    }
  };
  if (data.products) apply('products', catalogBlock('products', data.products));
  if (data.services) apply('services', catalogBlock('services', data.services));
  return { source: out, changed: out !== source, appended };
}
