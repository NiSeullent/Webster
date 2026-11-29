import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NewConversationScreen, NewGroupScreen } from '@/features/messages/MessagesScreens';

export const metadata: Metadata = { title: 'New message' };

const USER_ID = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * `/messages/new?user=<usr_>&draft=…` — the DM composer that `webster.dm.open` navigates to.
 * `/messages/new` without a user — a new group (or direct) conversation by handles.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ user?: string; draft?: string }> }) {
  const { user, draft } = await searchParams;
  if (user === undefined) return <NewGroupScreen />;
  if (!USER_ID.test(user)) notFound();
  return <NewConversationScreen userId={user} draft={draft?.slice(0, 1000)} />;
}
