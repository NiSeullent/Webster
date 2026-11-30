import type { Metadata } from 'next';
import { AdminActionsScreen } from '@/features/moderation/AdminScreens';

export const metadata: Metadata = { title: 'Actions · Moderation' };

const ID = /^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$/;

/** `/admin/actions?target_id=sit_…` pre-filters by target. */
export default async function Page({ searchParams }: { searchParams: Promise<{ target_id?: string }> }) {
  const { target_id } = await searchParams;
  return <AdminActionsScreen initialTargetId={target_id && ID.test(target_id) ? target_id : undefined} />;
}
