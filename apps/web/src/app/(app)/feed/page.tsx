import type { Metadata } from 'next';
import { FeedScreen } from '@/features/feed/FeedScreen';

export const metadata: Metadata = { title: 'Feed' };

export default function Page() {
  return <FeedScreen />;
}
