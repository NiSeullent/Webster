import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { uuidv4 } from '@webster/sdk';
import { Button, QueryState, Screen, Text, TextField, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';

/** One conversation (listMessages, sendMessage). Realtime delivery: Agent 06 (Stage B) via @webster/sdk/realtime. */
export default function ConversationScreen() {
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  const { viewer } = useSession();
  const { c } = useTokens();
  const msgs = useCursorList('listMessages', { path: { conversationId: conversationId ?? '' } }, { enabled: Boolean(conversationId) });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  return (
    <Screen>
      <QueryState loading={msgs.loading} error={msgs.error} onRetry={msgs.reload} feature="Messages">
        <View style={{ gap: 8 }}>
          {[...msgs.items].reverse().map((m) => (
            <View key={m.id} style={{ alignSelf: m.sender?.id === viewer?.id ? 'flex-end' : 'flex-start', backgroundColor: m.sender?.id === viewer?.id ? c.accent : c.surfaceAlt, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, maxWidth: '80%' }}>
              <Text style={{ color: m.sender?.id === viewer?.id ? c.onAccent : c.text }}>{m.deleted ? 'Message deleted' : (m.body ?? 'Shared something')}</Text>
            </View>
          ))}
        </View>
        <TextField label="Message" value={text} onChangeText={setText} multiline maxLength={4000} />
        <Button
          title="Send"
          variant="primary"
          icon="send"
          loading={sending}
          disabled={!text.trim()}
          onPress={async () => {
            setSending(true);
            try {
              await api.call('sendMessage', { path: { conversationId: conversationId! }, body: { client_id: uuidv4().replace(/-/g, ''), kind: 'text', body: text.trim() } });
              setText('');
              msgs.reload();
            } finally {
              setSending(false);
            }
          }}
        />
      </QueryState>
    </Screen>
  );
}
