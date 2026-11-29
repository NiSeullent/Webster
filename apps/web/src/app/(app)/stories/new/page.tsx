import type { Metadata } from 'next';
import { CreateStoryScreen } from '@/features/stories/CreateStoryScreen';

export const metadata: Metadata = { title: 'New story' };

export default function Page() {
  return <CreateStoryScreen />;
}
