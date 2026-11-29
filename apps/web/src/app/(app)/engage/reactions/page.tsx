import type { Metadata } from 'next';
import { ReactionsScreen } from '@/features/library/LibraryScreens';

export const metadata: Metadata = { title: 'Reactions' };

const ID = /^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$/;
const TYPES = ['site', 'page', 'story', 'comment'] as const;

/** `/engage/reactions?target_type=site&target_id=sit_…` */
export default async function Page({ searchParams }: { searchParams: Promise<{ target_type?: string; target_id?: string }> }) {
  const { target_type, target_id } = await searchParams;
  const ok = TYPES.includes(target_type as (typeof TYPES)[number]) && ID.test(target_id ?? '');
  return <ReactionsScreen target={ok ? { target_type: target_type as (typeof TYPES)[number], target_id: target_id! } : null} />;
}
