import type { Metadata } from 'next';
import { StoriesScreen } from '@/features/library/LibraryScreens';

export const metadata: Metadata = { title: 'Stories' };

export default function Page() {
  return <StoriesScreen />;
}
