import type { Metadata } from 'next';
import { AdminRolesScreen } from '@/features/moderation/AdminScreens';

export const metadata: Metadata = { title: 'Roles · Moderation' };

export default function Page() {
  return <AdminRolesScreen />;
}
