import type { Metadata } from 'next';
import { ConversationsScreen } from '@/features/messages/MessagesScreens';

export const metadata: Metadata = { title: 'Messages' };

export default function Page() {
  return <ConversationsScreen />;
}
