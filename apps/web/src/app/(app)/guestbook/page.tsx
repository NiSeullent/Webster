import type { Metadata } from 'next';
import { GuestbookScreen } from '@/features/guestbook/GuestbookScreen';

export const metadata: Metadata = { title: 'Guestbook' };

export default function Page() {
  return <GuestbookScreen />;
}
