import type { Metadata } from 'next';
import { GuestbookScreen } from '@/features/library/LibraryScreens';

export const metadata: Metadata = { title: 'Guestbook' };

export default function Page() {
  return <GuestbookScreen />;
}
