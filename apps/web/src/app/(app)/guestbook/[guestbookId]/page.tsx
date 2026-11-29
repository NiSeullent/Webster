import type { Metadata } from 'next';
import { GuestbookScreen } from '@/features/guestbook/GuestbookScreen';

export const metadata: Metadata = { title: 'Guestbook' };

export default async function Page({ params }: { params: Promise<{ guestbookId: string }> }) {
  const { guestbookId } = await params;
  return <GuestbookScreen guestbookId={guestbookId} />;
}
