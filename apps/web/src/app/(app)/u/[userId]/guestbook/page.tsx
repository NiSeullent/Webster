import type { Metadata } from 'next';
import { GuestbookScreen } from '@/features/guestbook/GuestbookScreen';

export const metadata: Metadata = { title: 'Guestbook' };

/** A user's guestbook on their profile route (getUserGuestbook). */
export default async function Page({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  return <GuestbookScreen userId={userId} />;
}
