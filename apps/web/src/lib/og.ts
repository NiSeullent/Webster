import 'server-only';
import type { Metadata } from 'next';
import type { Schema } from '@webster/sdk';
import { serverApi } from './api/server';

/**
 * Open Graph / Twitter metadata for a share path (`/s/…`, `/st/…`, `/@…`, `/c/…`) from `getOpenGraph`, which the API
 * always evaluates as an anonymous viewer (non-public targets yield a generic, noindex card).
 */
export async function shareMetadata(path: string, fallbackTitle = 'WEBSTER'): Promise<Metadata> {
  let og: Schema<'OpenGraph'> | null = null;
  try {
    const api = await serverApi();
    og = await api.call('getOpenGraph', { query: { path } });
  } catch {
    og = null;
  }
  if (!og) return { title: fallbackTitle, robots: { index: false } };
  return ogToMetadata(og);
}

export function ogToMetadata(og: Schema<'OpenGraph'>): Metadata {
  const images = og.image ? [{ url: og.image.url, width: og.image.width, height: og.image.height, alt: og.image.alt }] : undefined;
  const other: Record<string, string> = {};
  if (og.app_links.ios) other['al:ios:url'] = og.app_links.ios;
  if (og.app_links.android) other['al:android:url'] = og.app_links.android;
  return {
    title: { absolute: og.title },
    description: og.description,
    alternates: { canonical: og.canonical_url },
    robots: og.robots === 'noindex' ? { index: false, follow: false } : { index: true, follow: true },
    openGraph: {
      title: og.title,
      description: og.description,
      url: og.url,
      siteName: og.site_name,
      locale: og.locale,
      type: og.type === 'profile' ? 'profile' : og.type === 'article' ? 'article' : 'website',
      ...(images ? { images } : {}),
    },
    twitter: { card: og.twitter_card, title: og.title, description: og.description, ...(images ? { images: images.map((i) => i.url) } : {}) },
    ...(og.theme_color ? { other: { ...other, 'theme-color': og.theme_color } } : Object.keys(other).length ? { other } : {}),
  };
}
