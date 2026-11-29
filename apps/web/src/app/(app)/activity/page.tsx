import type { Metadata } from 'next';
import { ActivityScreen } from '@/features/library/LibraryScreens';

export const metadata: Metadata = { title: 'Activity' };

export default function Page() {
  return <ActivityScreen />;
}
