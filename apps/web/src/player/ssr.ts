import 'server-only';
/**
 * Server half of the player: fetches the published bundle with the viewer's cookie (getSiteBundle applies the same
 * access check as getPublicSite) so the first paint is server-rendered page HTML (fast first paint, crawlers) and the
 * client hydrates from the same bytes without a second download.
 */
import { headers } from 'next/headers';
import { serverApi } from '@/lib/api/server';
import { INLINE_BUNDLE_MAX, bytesToBase64, type BundleRef, type RenderEnv } from './model';

export async function loadBundleForSsr(siteId: string, build: BundleRef, signal?: AbortSignal): Promise<string | null> {
  if (build.bytes > INLINE_BUNDLE_MAX) return null;
  try {
    const api = await serverApi();
    const res = await api.fetchRaw('getSiteBundle', { path: { siteId, buildId: build.build_id }, ...(signal ? { signal } : {}) });
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > INLINE_BUNDLE_MAX) return null;
    return bytesToBase64(buf);
  } catch {
    return null;
  }
}

/** Locale of the first render: the first Accept-Language tag (time zone UTC until the client knows better). */
export async function renderEnv(): Promise<RenderEnv> {
  const lang = (await headers()).get('accept-language') ?? '';
  const first = lang.split(',')[0]?.split(';')[0]?.trim();
  return { locale: first && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(first) ? first : 'en', timeZone: 'UTC' };
}
