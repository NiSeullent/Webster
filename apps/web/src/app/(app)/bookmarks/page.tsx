import type { Metadata } from 'next';
import { BookmarksScreen } from '@/features/collections/CollectionScreens';

export const metadata: Metadata = { title: 'Bookmarks' };

export default function Page() {
  return <BookmarksScreen />;
}
