import type { Metadata } from 'next';
import { ProfileScreen } from '@/features/profile/ProfileScreen';

export const metadata: Metadata = { title: 'Profile' };

export default async function Page({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  return <ProfileScreen userId={userId} />;
}
