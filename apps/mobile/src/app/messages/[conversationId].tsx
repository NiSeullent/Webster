import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { isApiError, uploadMedia } from '@webster/sdk';
import { Button, notify, notifyError, QueryState, Screen, showActions, Text, TextButton, TextField, type ActionItem } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useRealtime } from '@/lib/realtime';
import { useSession } from '@/lib/session';
import { refreshUnread } from '@/lib/unread';
import { clientId, conversationTitle, MembersSheet, MessageBubble, messageBody, MessageReportSheet, type Conversation, type Message } from '@/features/dm';
import { conversationMenu, messageActions } from '@/features/dm-model';

/**
 * One conversation with realtime delivery over /v1/ws (A06): live messages, deletions, typing, read receipts
 * ("Seen"), mark-read while open, site shares by pasting a share URL, photo/video attachments from the library
 * (expo-image-picker, Expo Go compatible) uploaded with `uploadMedia` purpose `message`. Options: members & settings
 * for groups (rename, add, remove, leave), mute and archive (updateMembership). Long press a message: Report
 * (reportMessage) for others' messages, Delete (deleteMessage, leaves a tombstone) for your own.
 */
export default function ConversationScreen() {
  const { conversationId = '' } = useLocalSearchParams<{ conversationId: string }>();
  const { viewer } = useSession();
  const me = viewer?.id;
  const convQuery = useApiQuery('getConversation', { path: { conversationId } }, { enabled: Boolean(conversationId) });
  const [convLocal, setConvLocal] = useState<Conversation | null>(null);
  const conv = { ...convQuery, data: convLocal && convLocal.id === convQuery.data?.id ? convLocal : convQuery.data };
  const [membersOpen, setMembersOpen] = useState(false);
  const [reportFor, setReportFor] = useState<Message | null>(null);
  const msgs = useCursorList('listMessages', { path: { conversationId } }, { enabled: Boolean(conversationId) });
  const rt = useRealtime();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [reads, setReads] = useState<Record<string, string>>({});
  const lastMarked = useRef<string | null>(null);
  const typingSent = useRef(false);
  const { setItems } = msgs;

  useEffect(() => {
    if (!rt || !conversationId) return;
    rt.subscribe(conversationId).catch(() => undefined);
    const offs = [
      rt.on('message.created', (e) => {
        const m = e.data.message;
        if (m.conversation_id !== conversationId) return;
        setItems((xs) => (xs.some((x) => x.id === m.id) ? xs : [m, ...xs]));
        if (m.sender) setTyping((t) => ({ ...t, [m.sender!.id]: 0 }));
      }),
      rt.on('message.deleted', (e) => {
        if (e.data.conversation_id !== conversationId) return;
        setItems((xs) => xs.map((x) => (x.id === e.data.message_id ? { ...x, deleted: true, body: null, share: null, attachments: [] } : x)));
      }),
      rt.on('message.read', (e) => {
        if (e.data.conversation_id === conversationId) setReads((r) => ({ ...r, [e.data.user_id]: e.data.message_id }));
      }),
      rt.on('typing', (e) => {
        if (e.data.conversation_id === conversationId) setTyping((t) => ({ ...t, [e.data.user_id]: e.data.state === 'start' ? Date.now() + 7000 : 0 }));
      }),
      rt.on('gap', () => msgs.reload()),
    ];
    return () => {
      offs.forEach((off) => off());
      rt.unsubscribe(conversationId).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rt, conversationId, setItems]);

  useEffect(() => {
    const t = setInterval(() => setTyping((x) => Object.fromEntries(Object.entries(x).filter(([, until]) => until > Date.now()))), 1000);
    return () => clearInterval(t);
  }, []);

  const newest = msgs.items[0];
  useEffect(() => {
    if (!newest || newest.sender?.id === me || lastMarked.current === newest.id || conv.data?.viewer.state !== 'active') return;
    lastMarked.current = newest.id;
    if (rt && rt.state === 'open') rt.read(conversationId, newest.id).then(refreshUnread, () => undefined);
    else api.call('markConversationRead', { path: { conversationId }, body: { message_id: newest.id } }).then(refreshUnread, () => undefined);
  }, [newest, me, rt, conversationId, conv.data?.viewer.state]);

  const send = useCallback(async () => {
    const t = text.trim();
    if (!t) return;
    setSending(true);
    try {
      const m = await api.call('sendMessage', { path: { conversationId }, body: messageBody(t) });
      setItems((xs) => (xs.some((x) => x.id === m.id) ? xs : [m, ...xs]));
      setText('');
      if (typingSent.current) rt?.typing(conversationId, 'stop');
      typingSent.current = false;
    } catch (e) {
      Alert.alert('Not sent', isApiError(e) ? e.message : 'Check your connection.');
    } finally {
      setSending(false);
    }
  }, [text, conversationId, setItems, rt]);

  const attach = useCallback(async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Photos unavailable', 'Allow access to your photos to send an attachment.');
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 0.85, allowsMultipleSelection: false });
    const a = picked.canceled ? null : picked.assets[0];
    if (!a) return;
    setSending(true);
    try {
      const name = a.fileName || `attachment.${a.type === 'video' ? 'mp4' : 'jpg'}`;
      const type = a.mimeType || (a.type === 'video' ? 'video/mp4' : 'image/jpeg');
      const asset = await uploadMedia(api, { file: { uri: a.uri, name, type }, purpose: 'message' });
      const caption = text.trim();
      const m = await api.call('sendMessage', {
        path: { conversationId },
        body: { client_id: clientId(), kind: 'attachment', attachment_ids: [asset.id], ...(caption ? { body: caption } : {}) },
      });
      setItems((xs) => (xs.some((x) => x.id === m.id) ? xs : [m, ...xs]));
      if (caption) setText('');
    } catch (e) {
      Alert.alert('Not sent', isApiError(e) ? e.message : 'Check your connection.');
    } finally {
      setSending(false);
    }
  }, [text, conversationId, setItems]);

  const ordered = useMemo(() => [...msgs.items].reverse(), [msgs.items]);
  const myLast = msgs.items.find((m) => m.sender?.id === me && !m.deleted);
  const seen = Boolean(
    myLast &&
      conv.data?.members.some((mm) => mm.user.id !== me && ((reads[mm.user.id] ?? mm.last_read_message_id ?? '') >= myLast.id)),
  );
  const typists = Object.entries(typing)
    .filter(([id, until]) => id !== me && until > Date.now())
    .map(([id]) => conv.data?.members.find((mm) => mm.user.id === id)?.user.display_name ?? 'Someone');
  const requested = conv.data?.viewer.state === 'requested';

  const cv = conv.data;
  const options = () => {
    if (!cv) return;
    const patchViewer = async (body: { muted?: boolean; archived?: boolean }, ok: string) => {
      try {
        const v = await api.call('updateMembership', { path: { conversationId }, body });
        setConvLocal({ ...cv, viewer: v });
        notify(ok);
        refreshUnread();
      } catch (e) {
        notifyError(e);
      }
    };
    // A group has three actions + Cancel: showActions uses the in-app sheet on Android (its alert keeps three buttons).
    showActions(
      conversationTitle(cv, me),
      conversationMenu(cv).map((k): ActionItem => {
        switch (k) {
          case 'members':
            return { text: 'Members & settings', onPress: () => setMembersOpen(true) };
          case 'mute':
          case 'unmute':
            return { text: k === 'unmute' ? 'Unmute' : 'Mute', onPress: () => void patchViewer({ muted: k === 'mute' }, k === 'unmute' ? 'Unmuted' : 'Muted') };
          case 'archive':
          case 'unarchive':
            return { text: k === 'unarchive' ? 'Move to inbox' : 'Archive', onPress: () => void patchViewer({ archived: k === 'archive' }, k === 'unarchive' ? 'Moved to inbox' : 'Archived') };
        }
      }),
    );
  };
  const actionsFor = (m: Message) => {
    const acts = messageActions(m, me);
    if (acts.length === 0) return undefined;
    return () => {
      if (acts.includes('report')) return setReportFor(m);
      Alert.alert('Delete this message?', 'It is replaced by “Message deleted” for everyone.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await api.call('deleteMessage', { path: { conversationId, messageId: m.id } });
              setItems((xs) => xs.map((x) => (x.id === m.id ? { ...x, deleted: true, body: null, share: null, attachments: [] } : x)));
            } catch (e) {
              notifyError(e);
            }
          },
        },
      ]);
    };
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: conv.data ? conversationTitle(conv.data, me) : 'Conversation', headerRight: () => (cv ? <TextButton title="Options" onPress={options} /> : null) }} />
      {cv?.kind === 'group' ? (
        <Text variant="footnote" secondary>
          {cv.member_count} members{cv.viewer.muted ? ' · muted' : ''}{cv.viewer.archived ? ' · archived' : ''}
        </Text>
      ) : cv?.viewer.muted || cv?.viewer.archived ? (
        <Text variant="footnote" secondary>
          {[cv.viewer.muted ? 'Muted' : '', cv.viewer.archived ? 'Archived' : ''].filter(Boolean).join(' · ')}
        </Text>
      ) : null}
      <QueryState loading={(msgs.loading && msgs.items.length === 0) || (conv.loading && !conv.data)} error={conv.data ? msgs.error : conv.error} onRetry={msgs.reload} feature="Messages">
        {msgs.hasMore ? <Button title="Earlier messages" variant="ghost" loading={msgs.loadingMore} onPress={msgs.loadMore} /> : null}
        <View style={{ gap: 8 }} accessibilityLabel="Messages">
          {ordered.map((m, i) => (
            <MessageBubble key={m.id} m={m} mine={m.sender?.id === me} onActions={actionsFor(m)} showSender={cv?.kind === 'group' && m.sender?.id !== me && ordered[i - 1]?.sender?.id !== m.sender?.id} />
          ))}
        </View>
        {seen ? (
          <Text variant="caption" secondary style={{ alignSelf: 'flex-end' }}>
            Seen
          </Text>
        ) : null}
        {typists.length > 0 ? (
          <Text variant="caption" secondary accessibilityRole="alert">
            {typists.join(', ')} {typists.length > 1 ? 'are' : 'is'} typing…
          </Text>
        ) : null}
        {requested ? (
          <Text secondary>Accept this message request (Messages → Requests) to reply.</Text>
        ) : (
          <>
            <TextField
              label="Message"
              value={text}
              onChangeText={(v) => {
                setText(v);
                if (v.trim() && rt) {
                  rt.typing(conversationId, 'start');
                  typingSent.current = true;
                }
              }}
              multiline
              maxLength={4000}
            />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button title="Photo" variant="secondary" icon="plus" disabled={sending} onPress={attach} />
              <Button title="Send" variant="primary" icon="send" loading={sending} disabled={!text.trim()} onPress={send} />
            </View>
          </>
        )}
      </QueryState>
      {cv && membersOpen ? (
        <MembersSheet
          conv={cv}
          meId={me}
          onClose={() => setMembersOpen(false)}
          onChange={setConvLocal}
          onLeft={() => {
            setMembersOpen(false);
            router.replace('/messages');
          }}
        />
      ) : null}
      {reportFor ? <MessageReportSheet conversationId={conversationId} message={reportFor} onClose={() => setReportFor(null)} /> : null}
    </Screen>
  );
}
