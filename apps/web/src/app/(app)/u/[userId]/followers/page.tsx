import type { Metadata } from 'next';
import { FollowListScreen } from '@/features/social/SocialScreens';

export const metadata: Metadata = { title: 'Followers' };

export default async function Page({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  return <FollowListScreen userId={userId} kind="followers" />;
}
