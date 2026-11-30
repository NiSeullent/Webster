/** Shared DM helpers for the mobile screens (A06): message bodies, previews, bubbles, the group members sheet and the message report sheet. */
import { useEffect, useState } from 'react';
import { Image, Linking, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { uuidv4, type Schema } from '@webster/sdk';
import { Button, List, notify, QueryState, Segmented, Sheet, SwitchRow, Text, TextField, errorText, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { mapIncomingPath } from '@/lib/deeplinks';
import { REPORT_REASONS, type ReportReason } from '@/features/report/model';
import { canManageGroup, canRemoveMember } from './dm-model';
import { UserRow } from './social';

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

/**
 * One message. `onActions` (long press, or the accessibility action "Message actions") opens Report / Delete
 * (features/dm-model.ts `messageActions`); `showSender` labels group messages.
 */
export function MessageBubble({ m, mine, onActions, showSender }: { m: Message; mine: boolean; onActions?: () => void; showSender?: boolean }) {
  const { c } = useTokens();
  if (m.kind === 'system') {
    return (
      <Text variant="caption" secondary style={{ alignSelf: 'center' }}>
        {preview(m)}
      </Text>
    );
  }
  return (
    <Pressable
      accessibilityLabel={`${mine ? 'You' : (m.sender?.display_name ?? 'Someone')}: ${preview(m)}`}
      accessibilityHint={onActions ? 'Long press for actions' : undefined}
      accessibilityActions={onActions ? [{ name: 'longpress', label: 'Message actions' }] : undefined}
      onAccessibilityAction={(e) => e.nativeEvent.actionName === 'longpress' && onActions?.()}
      onLongPress={onActions}
      delayLongPress={350}
      style={{ alignSelf: mine ? 'flex-end' : 'flex-start', backgroundColor: mine ? c.accent : c.surfaceAlt, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, maxWidth: '82%', gap: 6 }}
    >
      {showSender && m.sender ? (
        <Text variant="caption" secondary>
          {m.sender.display_name}
        </Text>
      ) : null}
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
    </Pressable>
  );
}

/**
 * Group members & settings (G3 DM group): rename (updateConversation), add people (search → addConversationMembers),
 * remove (removeConversationMember, by rank), leave (leaveConversation). The server enforces the same rules.
 */
export function MembersSheet({ conv, meId, onClose, onChange, onLeft }: { conv: Conversation; meId?: string; onClose: () => void; onChange: (c: Conversation) => void; onLeft: () => void }) {
  const [title, setTitle] = useState(conv.title ?? '');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const manage = canManageGroup(conv.viewer.role);
  useEffect(() => {
    const h = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const results = useCursorList('search', { query: { q: query || 'x', type: 'users' } }, { enabled: manage && query.length > 0 });
  const active = conv.members.filter((m) => m.state === 'active' || m.state === 'requested');
  const memberIds = new Set(active.map((m) => m.user.id));
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const reload = async () => onChange(await api.call('getConversation', { path: { conversationId: conv.id } }));
  return (
    <Sheet open onClose={onClose} title="Members & settings">
      {manage ? (
        <View style={{ gap: 8 }}>
          <TextField label="Group name" value={title} onChangeText={setTitle} maxLength={80} />
          <Button
            title="Rename"
            loading={busy === 'rename'}
            disabled={!title.trim() || title.trim() === (conv.title ?? '')}
            onPress={() =>
              run('rename', async () => {
                onChange(await api.call('updateConversation', { path: { conversationId: conv.id }, body: { title: title.trim() } }));
                notify('Renamed');
              })
            }
          />
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" secondary>
          {error}
        </Text>
      ) : null}
      <Text variant="bodyStrong">{`${conv.member_count} members`}</Text>
      <List>
        {active.map((m) => (
          <UserRow
            key={m.user.id}
            user={m.user}
            subtitle={`${m.role}${m.state === 'requested' ? ' · invited' : ''}${m.user.id === meId ? ' · you' : ''}`}
            trailing={
              canRemoveMember(conv.viewer.role, m, m.user.id === meId) ? (
                <Button
                  title="Remove"
                  variant="ghost"
                  loading={busy === m.user.id}
                  onPress={() =>
                    run(m.user.id, async () => {
                      await api.call('removeConversationMember', { path: { conversationId: conv.id, userId: m.user.id } });
                      await reload();
                    })
                  }
                />
              ) : undefined
            }
          />
        ))}
      </List>
      {manage ? (
        <View style={{ gap: 8 }}>
          <TextField label="Add people" placeholder="Search people" value={q} onChangeText={setQ} autoCapitalize="none" />
          {query ? (
            <QueryState loading={results.loading} error={results.error} onRetry={results.reload} feature="People" empty={results.items.length === 0} emptyTitle="No people found" emptyIcon="search">
              <List>
                {results.items
                  .filter((h) => h.user && !memberIds.has(h.user.id))
                  .map((h) => {
                    const u = h.user!;
                    return (
                      <UserRow
                        key={u.id}
                        user={u}
                        onPress={() =>
                          run(`add-${u.id}`, async () => {
                            onChange(await api.call('addConversationMembers', { path: { conversationId: conv.id }, body: { user_ids: [u.id] } }));
                            notify(`Added ${u.display_name}`);
                          })
                        }
                        trailing={<Text variant="footnote">{busy === `add-${u.id}` ? 'Adding…' : 'Add'}</Text>}
                      />
                    );
                  })}
              </List>
            </QueryState>
          ) : null}
        </View>
      ) : null}
      <Button
        title="Leave group"
        variant="danger"
        loading={busy === 'leave'}
        onPress={() =>
          run('leave', async () => {
            await api.call('leaveConversation', { path: { conversationId: conv.id } });
            notify('You left the group');
            onLeft();
          })
        }
      />
    </Sheet>
  );
}

/** Report a message (G3 DM report, reportMessage): the message and up to 5 earlier ones are shared as evidence. */
export function MessageReportSheet({ conversationId, message, onClose }: { conversationId: string; message: Message; onClose: () => void }) {
  const [reason, setReason] = useState<ReportReason>('spam');
  const [details, setDetails] = useState('');
  const [block, setBlock] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet open onClose={onClose} title="Report message">
      <Text secondary>The message and up to 5 earlier messages are shared with WEBSTER moderators.</Text>
      <Segmented label="Reason" value={reason} onChange={setReason} options={REPORT_REASONS} />
      <TextField label="Details (optional)" value={details} onChangeText={setDetails} multiline maxLength={1000} error={error} />
      <SwitchRow label={`Block ${message.sender?.display_name ?? 'this user'}`} value={block} onChange={setBlock} />
      <Button
        title="Report"
        variant="danger"
        icon="flag"
        loading={pending}
        onPress={async () => {
          setPending(true);
          setError(null);
          try {
            await api.call('reportMessage', {
              path: { conversationId, messageId: message.id },
              body: { reason, ...(details.trim() ? { details: details.trim() } : {}), include_context_messages: 5, block_user: block },
            });
            notify('Thanks — we’ll review it.');
            onClose();
          } catch (e) {
            setError(errorText(e));
          } finally {
            setPending(false);
          }
        }}
      />
    </Sheet>
  );
}
