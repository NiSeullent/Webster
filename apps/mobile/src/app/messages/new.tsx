import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { isApiError } from '@webster/sdk';
import { Button, QueryState, Screen, TextField } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery } from '@/lib/hooks';
import { messageBody } from '@/features/dm';

/** New direct message to `?user=<usr_>` (createConversation when the viewer sends; `webster.dm.open`) — A06. */
export default function NewMessageScreen() {
  const { user = '', draft = '' } = useLocalSearchParams<{ user: string; draft?: string }>();
  const target = useApiQuery('getUser', { path: { userId: user } }, { enabled: Boolean(user) });
  const [text, setText] = useState(draft);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  return (
    <Screen title={target.data ? target.data.display_name : 'New message'} subtitle={target.data ? `@${target.data.handle}` : undefined}>
      <QueryState loading={target.loading} error={target.error} onRetry={target.reload} feature="Messages">
        <TextField label="Message" value={text} onChangeText={setText} multiline maxLength={4000} error={error} />
        <Button
          title="Send"
          variant="primary"
          icon="send"
          loading={sending}
          disabled={!text.trim()}
          onPress={async () => {
            setSending(true);
            setError(null);
            try {
              const c = await api.call('createConversation', { body: { kind: 'direct', user_ids: [user], message: messageBody(text.trim()) } });
              router.replace(`/messages/${c.id}`);
            } catch (e) {
              setError(isApiError(e) ? e.message : 'Check your connection.');
            } finally {
              setSending(false);
            }
          }}
        />
      </QueryState>
    </Screen>
  );
}
