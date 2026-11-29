import type { Metadata } from 'next';
import { ConversationScreen } from '@/features/messages/MessagesScreens';

export const metadata: Metadata = { title: 'Messages' };

export default async function Page({ params }: { params: Promise<{ conversationId: string }> }) {
  const { conversationId } = await params;
  return <ConversationScreen conversationId={conversationId} />;
}
