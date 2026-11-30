/**
 * Shop focus (pure; tests/shop-focus.test.mjs): Explore's product and service search hits open
 * `/b/<businessId>?focus=product:<prd_…>|service:<svc_…>`, and the shop page shows that item first, highlighted.
 */
export type ShopFocus = { kind: 'product'; id: string } | { kind: 'service'; id: string };

const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
const FOCUS = new RegExp(`^(product):(prd_${ULID})$|^(service):(svc_${ULID})$`);

export function shopFocusRoute(businessId: string, focus?: ShopFocus | null): string {
  const base = `/b/${encodeURIComponent(businessId)}`;
  return focus ? `${base}?${new URLSearchParams({ focus: `${focus.kind}:${focus.id}` }).toString()}` : base;
}

/** The `focus` route parameter; null when absent or malformed (the shop opens normally). */
export function parseShopFocus(raw: unknown): ShopFocus | null {
  if (typeof raw !== 'string') return null;
  const m = FOCUS.exec(raw);
  if (!m) return null;
  return m[1] ? { kind: 'product', id: m[2]! } : { kind: 'service', id: m[4]! };
}
