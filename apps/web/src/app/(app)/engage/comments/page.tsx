import type { Metadata } from 'next';
import { CommentsScreen } from '@/features/engage/EngageScreens';

export const metadata: Metadata = { title: 'Comments' };

const ID = /^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$/;
const TYPES = ['site', 'page', 'story'] as const;

/** `/engage/comments?target_type=site&target_id=sit_…` (`&site_id=sit_…` optional for a page target). */
export default async function Page({ searchParams }: { searchParams: Promise<{ target_type?: string; target_id?: string; site_id?: string }> }) {
  const { target_type, target_id, site_id } = await searchParams;
  const ok = TYPES.includes(target_type as (typeof TYPES)[number]) && ID.test(target_id ?? '');
  const site = site_id && ID.test(site_id) && site_id.startsWith('sit_') ? site_id : undefined;
  return <CommentsScreen target={ok ? { target_type: target_type as (typeof TYPES)[number], target_id: target_id! } : null} siteId={site} />;
}
