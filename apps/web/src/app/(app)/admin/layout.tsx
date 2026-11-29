import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { getViewerOrNull } from '@/lib/api/server';
import { AdminForbidden } from '@/features/moderation/AdminScreens';

export const dynamic = 'force-dynamic';

/**
 * Moderation console guard. Anonymous viewers sign in first; viewers without a moderator/admin role get the 403 screen
 * (the API refuses every admin call for them anyway: the console never relies on this check for authorization).
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewerOrNull();
  if (!viewer) redirect('/login?next=/admin');
  const staff = (viewer.roles ?? []).some((r) => r === 'admin' || r === 'moderator');
  if (!staff) return <AdminForbidden />;
  return <>{children}</>;
}
