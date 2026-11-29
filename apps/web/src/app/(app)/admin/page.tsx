import type { Metadata } from 'next';
import { AdminHomeScreen } from '@/features/moderation/AdminScreens';

export const metadata: Metadata = { title: 'Moderation console' };

export default function Page() {
  return <AdminHomeScreen />;
}
