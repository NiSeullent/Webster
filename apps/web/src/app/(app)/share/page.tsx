import type { Metadata } from 'next';
import { ShareLinksScreen } from '@/features/library/LibraryScreens';

export const metadata: Metadata = { title: 'Share links' };

export default function Page() {
  return <ShareLinksScreen />;
}
