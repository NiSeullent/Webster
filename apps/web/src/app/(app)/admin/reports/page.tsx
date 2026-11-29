import type { Metadata } from 'next';
import { AdminReportsScreen } from '@/features/moderation/AdminScreens';

export const metadata: Metadata = { title: 'Reports · Moderation' };

export default function Page() {
  return <AdminReportsScreen />;
}
