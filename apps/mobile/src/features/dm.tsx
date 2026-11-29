/** Shared DM helpers for the mobile screens (A06). */
import { Image, Linking, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { uuidv4, type Schema } from '@webster/sdk';
import { Text, useTokens } from '@/ui';
import { mapIncomingPath } from '@/lib/deeplinks';

export type Conversation = Schema<'Conversation'>;
export type Message = Schema<'Message'>;

export const clientId = () => uuidv4().replace(/-/g, '');
const SITE_LINK = /(?:https?:\/\/[^\s/]+)?\/s\/(sit_[0-9A-HJKMNP-TV-Z]{26})\b\S*/;

/** A pasted share URL (`/s/<siteId>`) becomes a site_share message. */
export function messageBody(text: string): Schema<'MessageCreate'> {
  const m = SITE_LINK.exec(text);
  if (m) {
    const caption = text.replace(m[0], '').trim();
    return { client_id: clientId(), kind: 'site_share', share: { target_type: 'site', target_id: m[1]! }, ...(caption ? { body: caption } : {}) };
  }
  return { client_id: clientId(), kind: 'text', body: text };
}

export function conversationTitle(c: Conversation, meId: string | undefined): string {
  if (c.title) return c.title;
  return c.members.filter((m) => m.user.id !== meId).map((m) => m.user.display_name).join(', ') || 'Conversation';
}

export function preview(m: Message | null | undefined): string {
  if (!m) return 'No messages yet';
  if (m.deleted) return 'Message deleted';
  if (m.kind === 'system') return 'Conversation updated';
  if (m.kind === 'site_share') return m.body || `Shared ${m.share?.title || 'a link'}`;
  if (m.kind === 'attachment') return m.body || 'Sent an attachment';
  return m.body ?? '';
}

function openShare(url: string) {
  try {
    const path = new URL(url).pathname;
    const mapped = mapIncomingPath(path);
    if (mapped) return router.push(mapped as never);
  } catch {
    /* fall through */
  }
  void Linking.openURL(url);
}

export function MessageBubble({ m, mine }: { m: Message; mine: boolean }) {
  const { c } = useTokens();
  if (m.kind === 'system') {
    return (
      <Text variant="caption" secondary style={{ alignSelf: 'center' }}>
        {preview(m)}
      </Text>
    );
  }
  return (
    <View
      accessibilityLabel={`${mine ? 'You' : (m.sender?.display_name ?? 'Someone')}: ${preview(m)}`}
      style={{ alignSelf: mine ? 'flex-end' : 'flex-start', backgroundColor: mine ? c.accent : c.surfaceAlt, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, maxWidth: '82%', gap: 6 }}
    >
      {m.deleted ? (
        <Text style={{ color: mine ? c.onAccent : c.textSecondary, fontStyle: 'italic' }}>메시지가 삭제되었습니다</Text>
      ) : (
        <>
          {m.share ? (
            <Pressable
              accessibilityRole="link"
              disabled={!m.share.available}
              onPress={() => m.share && openShare(m.share.url)}
              style={{ backgroundColor: c.bgElevated, borderRadius: 12, padding: 8, gap: 2, minWidth: 200 }}
            >
              <Text variant="caption" secondary>
                {m.share.target_type.toUpperCase()}
              </Text>
              <Text variant="bodyStrong">{m.share.available ? m.share.title || 'Shared content' : '볼 수 없는 콘텐츠'}</Text>
              {m.share.owner ? (
                <Text variant="footnote" secondary>
                  @{m.share.owner.handle}
                </Text>
              ) : null}
            </Pressable>
          ) : null}
          {m.attachments.map((a) =>
            a.mime.startsWith('image/') ? (
              <Image key={a.id} source={{ uri: a.url }} accessibilityLabel={a.alt ?? 'Image attachment'} style={{ width: 200, height: 200, borderRadius: 12 }} resizeMode="cover" />
            ) : (
              <Text key={a.id} style={{ color: mine ? c.onAccent : c.text }}>
                Attachment · {a.mime}
              </Text>
            ),
          )}
          {m.body ? <Text style={{ color: mine ? c.onAccent : c.text }}>{m.body}</Text> : null}
        </>
      )}
    </View>
  );
}
