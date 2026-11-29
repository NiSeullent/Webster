'use client';
/**
 * Publishes a business's catalog into its linked site: reads the site's main.wview, rewrites the marked
 * `fill products = […]` / `fill services = […]` blocks with the real product and service ids (@webster/templates
 * catalog sync — the same format the server seeder writes), saves a version and publishes it. The server compiles
 * it in the sandbox; compile errors come back as 422 compile_failed.
 */
import { collectAll, type Schema } from '@webster/sdk';
import { catalogSlots, syncCatalog, type CatalogProduct, type CatalogService } from '@webster/templates';
import { browserApi } from '@/lib/api/browser';

export interface CatalogPublishResult {
  siteId: string;
  version: Schema<'SiteVersionSummary'>;
  slots: string[];
  changed: boolean;
}

export async function catalogOf(businessId: string): Promise<{ products: CatalogProduct[]; services: CatalogService[] }> {
  const api = browserApi();
  const products = await collectAll(api, 'listProducts', { path: { businessId }, query: { status: 'active' } });
  const services = await collectAll(api, 'listServices', { path: { businessId } });
  return {
    products: products.map((p) => ({
      id: p.id,
      title: p.title,
      price: p.price.amount,
      currency: p.price.currency,
      description: p.description || null,
      soldOut: !p.in_stock,
    })),
    services: services
      .filter((s) => s.status === 'active')
      .map((s) => ({ id: s.id, title: s.title, minutes: s.duration_minutes, price: s.price?.amount ?? null, currency: s.price?.currency ?? 'KRW', description: s.description || null })),
  };
}

/** Syncs the catalog into `siteId`'s main.wview and publishes the site. */
export async function publishCatalog(siteId: string, businessId: string): Promise<CatalogPublishResult> {
  const api = browserApi();
  const file = await api.call('getSiteFile', { path: { siteId, filePath: 'main.wview' } });
  const slots = catalogSlots(file.content);
  let changed = false;
  if (slots.length > 0) {
    const cat = await catalogOf(businessId);
    const res = syncCatalog(file.content, { ...(slots.includes('products') ? { products: cat.products } : {}), ...(slots.includes('services') ? { services: cat.services } : {}) }, { append: false });
    if (res.changed) {
      changed = true;
      await api.call('putSiteFile', { path: { siteId, filePath: 'main.wview' }, body: { content: res.source, base_revision: file.revision } });
    }
  }
  const version = await api.call('saveVersion', { path: { siteId }, body: { message: slots.length ? 'Catalog sync' : 'Publish' } });
  await api.call('publishSite', { path: { siteId }, body: { version_id: version.id, confirm: true } });
  return { siteId, version, slots, changed };
}
