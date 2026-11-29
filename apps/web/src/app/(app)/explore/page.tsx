import type { Metadata } from 'next';
import { ExploreScreen } from '@/features/explore/ExploreScreen';

export const metadata: Metadata = { title: 'Explore' };

export default function Page() {
  return <ExploreScreen />;
}
