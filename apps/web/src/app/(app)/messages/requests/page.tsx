import type { Metadata } from 'next';
import { MessageRequestsScreen } from '@/features/messages/MessagesScreens';

export const metadata: Metadata = { title: 'Message requests' };

export default function Page() {
  return <MessageRequestsScreen />;
}
