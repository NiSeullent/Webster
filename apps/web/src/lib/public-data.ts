import 'server-only';
import { cache } from 'react';
import { isApiError, type Schema } from '@webster/sdk';
import { PLATFORM_ACTIONS, type PlatformActionName } from '@webster/wir';
import { serverApi } from './api/server';

const SITE_ID = /^sit_[0-9A-HJKMNP-TV-Z]{26}$/;
const STORY_ID = /^sto_[0-9A-HJKMNP-TV-Z]{26}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export const isSiteId = (v: string) => SITE_ID.test(v);
export const isStoryId = (v: string) => STORY_ID.test(v);
export const isSlug = (v: string) => SLUG.test(v);

export type Loaded<T> =
  | { status: 'ok'; data: T }
  | { status: 'not_found' }
  /** 401 for a signed-out viewer: the age-restriction sign-in prompt (data-model.md D-5.4). */
  | { status: 'sign_in' }
  /** Any other failure (5xx, network): the share page's regular error state. */
  | { status: 'unavailable' };

async function load<T>(fn: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { status: 'ok', data: await fn() };
  } catch (e) {
    if (isApiError(e) && (e.status === 404 || e.status === 410)) return { status: 'not_found' };
    if (isApiError(e) && e.status === 401) return { status: 'sign_in' };
    return { status: 'unavailable' };
  }
}

/** `getPublicSite` as the viewer (cookie forwarded). Deduplicated per request (metadata + page). */
export const loadPublicSite = cache(async (siteId: string): Promise<Loaded<Schema<'PublicSite'>>> => {
  if (!isSiteId(siteId)) return { status: 'not_found' };
  return load(async () => (await serverApi()).call('getPublicSite', { path: { siteId } }));
});

export const loadStory = cache(async (storyId: string): Promise<Loaded<Schema<'Story'>>> => {
  if (!isStoryId(storyId)) return { status: 'not_found' };
  return load(async () => (await serverApi()).call('getStory', { path: { storyId } }));
});

/** `?intent=<platform action>` hand-off from embeds (runtime.md §7.4); anything else is ignored. */
export function parseIntent(v: string | string[] | undefined): PlatformActionName | null {
  const s = Array.isArray(v) ? v[0] : v;
  return s && (PLATFORM_ACTIONS as readonly string[]).includes(s) ? (s as PlatformActionName) : null;
}
