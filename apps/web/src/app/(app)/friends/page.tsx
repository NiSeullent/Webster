import type { Metadata } from 'next';
import { FriendsScreen } from '@/features/social/SocialScreens';

export const metadata: Metadata = { title: 'Friends' };

export default function Page() {
  return <FriendsScreen />;
}
