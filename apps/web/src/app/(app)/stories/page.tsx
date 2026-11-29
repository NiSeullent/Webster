import type { Metadata } from 'next';
import { StoriesScreen } from '@/features/stories/StoriesScreen';

export const metadata: Metadata = { title: 'Stories' };

export default function Page() {
  return <StoriesScreen />;
}
