import type { Metadata } from 'next';
import { BookmarksScreen } from '@/features/library/LibraryScreens';

export const metadata: Metadata = { title: 'Bookmarks' };

export default function Page() {
  return <BookmarksScreen />;
}
