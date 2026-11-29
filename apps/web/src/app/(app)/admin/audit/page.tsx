import type { Metadata } from 'next';
import { AdminAuditScreen } from '@/features/moderation/AdminScreens';

export const metadata: Metadata = { title: 'Audit log · Moderation' };

export default function Page() {
  return <AdminAuditScreen />;
}
