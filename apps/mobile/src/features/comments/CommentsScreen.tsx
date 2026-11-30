/**
 * Comments of a site / page / story with one level of replies (G4 Comments + Replies): listComments,
 * listCommentReplies ("View N replies"), createComment (comment / reply), editComment and deleteComment for authors,
 * pinComment / unpinComment and deleteComment for the site owner, like toggles (react) and Report for everyone else.
 * The thread model is src/features/comments/thread.ts; the server checks every operation.
 */
import { router, Stack } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Button, LoadMore, notify, notifyError, QueryState, Screen, Segmented, Text, TextButton, TextField, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { Initial } from '@/features/social';
import { reportRoute } from '@/features/report/model';
import { applyCreated, applyEdited, applyRemoved, buildThread, commentPermissions, repliesQuery, withRepliesPage, type Comment, type ThreadState } from './thread';
import { reactionsRoute, type EngageTarget } from './route';

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function Composer({ label, initial = '', onSubmit, onCancel }: { label: string; initial?: string; onSubmit: (body: string) => Promise<boolean>; onCancel?: () => void }) {
  const [body, setBody] = useState(initial);
  const [pending, setPending] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      <TextField label={label} value={body} onChangeText={setBody} multiline maxLength={2000} />
      <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
        {onCancel ? <Button title="Cancel" variant="ghost" onPress={onCancel} /> : null}
        <Button
          title="Post"
          variant="primary"
          loading={pending}
          disabled={!body.trim()}
          onPress={async () => {
            setPending(true);
            const ok = await onSubmit(body.trim());
            setPending(false);
            if (ok) setBody('');
          }}
        />
      </View>
    </View>
  );
}

function CommentItem({
  c,
  depth,
  ownerId,
  highlighted,
  editing,
  onEdit,
  onReply,
  onChanged,
  onRemoved,
}: {
  c: Comment;
  depth: 0 | 1;
  ownerId: string | null;
  highlighted: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onReply: () => void;
  onChanged: (c: Comment) => void;
  onRemoved: (c: Comment) => void;
}) {
  const { viewer } = useSession();
  const { c: col, space } = useTokens();
  const perm = commentPermissions(c, viewer?.id, ownerId);
  const liked = c.viewer_reactions.includes('like');
  const name = c.author?.display_name ?? (c.deleted ? 'Deleted' : 'Unknown');
  const remove = () =>
    Alert.alert('Delete this comment?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.call('deleteComment', { path: { commentId: c.id } });
            onRemoved(c);
            notify('Comment deleted');
          } catch (e) {
            notifyError(e);
          }
        },
      },
    ]);
  return (
    <View
      accessibilityLabel={`${name}: ${c.deleted ? 'Comment deleted' : c.body}`}
      style={{ flexDirection: 'row', gap: space.sm, marginLeft: depth ? 40 : 0, padding: space.sm, borderRadius: 12, borderWidth: highlighted ? 1 : 0, borderColor: col.accent }}
    >
      <Initial name={name} size={depth ? 24 : 32} uri={c.author?.avatar?.url} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {c.author ? (
            <Pressable accessibilityRole="link" onPress={() => router.push(`/u/${c.author!.id}`)}>
              <Text variant="bodyStrong">{c.author.display_name}</Text>
            </Pressable>
          ) : (
            <Text variant="bodyStrong">{name}</Text>
          )}
          <Text variant="caption" secondary>
            {ago(c.created_at)}
            {c.edited_at ? ' · edited' : ''}
          </Text>
          {c.pinned ? (
            <Text variant="caption" style={{ color: col.accent, fontWeight: '700' }}>
              Pinned
            </Text>
          ) : null}
        </View>
        {c.deleted ? (
          <Text secondary style={{ fontStyle: 'italic' }}>
            Comment deleted
          </Text>
        ) : editing ? (
          <Composer
            label="Edit comment"
            initial={c.body}
            onCancel={() => onEdit(false)}
            onSubmit={async (body) => {
              try {
                onChanged(await api.call('editComment', { path: { commentId: c.id }, body: { body } }));
                onEdit(false);
                return true;
              } catch (e) {
                notifyError(e);
                return false;
              }
            }}
          />
        ) : (
          <Text>{c.body}</Text>
        )}
        {!c.deleted && !editing ? (
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <TextButton
              title={`👍${c.reaction_count ? ` ${c.reaction_count}` : ''}`}
              accessibilityLabel={`${liked ? 'Unlike' : 'Like'} comment${c.reaction_count ? `, ${c.reaction_count}` : ''}`}
              onPress={async () => {
                if (!viewer) return router.push('/login');
                try {
                  const r = await api.call('react', { body: { target_type: 'comment', target_id: c.id, kind: 'like', op: 'toggle' } });
                  onChanged({ ...c, reaction_count: r.summary.total, viewer_reactions: r.summary.viewer_kinds });
                } catch (e) {
                  notifyError(e);
                }
              }}
            />
            {perm.canReply ? <TextButton title="Reply" onPress={onReply} /> : null}
            {perm.canEdit ? <TextButton title="Edit" onPress={() => onEdit(true)} /> : null}
            {perm.canPin ? (
              <TextButton
                title={c.pinned ? 'Unpin' : 'Pin'}
                onPress={async () => {
                  try {
                    if (c.pinned) await api.call('unpinComment', { path: { commentId: c.id } });
                    else await api.call('pinComment', { path: { commentId: c.id } });
                    onChanged({ ...c, pinned: !c.pinned });
                    notify(c.pinned ? 'Unpinned' : 'Pinned');
                  } catch (e) {
                    notifyError(e);
                  }
                }}
              />
            ) : null}
            {perm.canDelete ? <TextButton title="Delete" danger onPress={remove} /> : null}
            {perm.canReport ? <TextButton title="Report" onPress={() => router.push(reportRoute({ target_type: 'comment', target_id: c.id, subject: `${name}’s comment` }) as never)} /> : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** The comments screen for one target; the owner of `siteId` (or of the story) moderates: pin / delete. */
export function CommentsScreen({ target, siteId, highlight }: { target: EngageTarget; siteId: string | null; highlight: string | null }) {
  const { viewer } = useSession();
  const [sort, setSort] = useState<'recent' | 'top'>('recent');
  const list = useCursorList('listComments', { query: { ...target, sort } });
  const [replies, setReplies] = useState<ThreadState['replies']>({});
  const [cursors, setCursors] = useState<NonNullable<ThreadState['cursors']>>({});
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [loadingReplies, setLoadingReplies] = useState<string | null>(null);
  // The site owner moderates: the site (getPublicSite) or the story (getStory) decides who that is.
  const sid = siteId ?? (target.target_type === 'site' ? target.target_id : (list.items[0]?.site_id ?? null));
  const site = useApiQuery('getPublicSite', { path: { siteId: sid ?? '' } }, { enabled: Boolean(sid) && target.target_type !== 'story' });
  const story = useApiQuery('getStory', { path: { storyId: target.target_id } }, { enabled: target.target_type === 'story' });
  const ownerId = target.target_type === 'story' ? (story.data?.owner.id ?? null) : (site.data?.owner.id ?? null);
  const closed = site.data ? !site.data.comments_enabled : false;

  const state: ThreadState = useMemo(() => ({ top: list.items, replies, cursors }), [list.items, replies, cursors]);
  const { setItems } = list;
  const commit = useCallback(
    (next: ThreadState) => {
      setItems(() => next.top);
      setReplies(next.replies);
      setCursors(next.cursors ?? {});
    },
    [setItems],
  );
  const rows = buildThread(state);

  async function loadReplies(parentId: string) {
    setLoadingReplies(parentId);
    try {
      // Each "View N more replies" tap loads the next cursor page (50 replies), not page 1 again.
      const page = await api.call('listCommentReplies', { path: { commentId: parentId }, query: repliesQuery(state, parentId) });
      commit(withRepliesPage(state, parentId, page));
    } catch (e) {
      notifyError(e);
    } finally {
      setLoadingReplies(null);
    }
  }

  async function post(body: string, parentId?: string): Promise<boolean> {
    try {
      const c = await api.call('createComment', { body: { ...target, body, ...(parentId ? { parent_id: parentId } : {}) } });
      commit(applyCreated(state, c));
      if (parentId) setReplyTo(null);
      return true;
    } catch (e) {
      notifyError(e, 'Not posted');
      return false;
    }
  }

  return (
    <Screen title="Comments">
      <Stack.Screen options={{ title: 'Comments' }} />
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        <Button title="Reactions" icon="heart" onPress={() => router.push(reactionsRoute(target) as never)} />
        {target.target_type === 'site' ? <Button title="Open site" icon="feed" onPress={() => router.push(`/s/${target.target_id}`)} /> : null}
      </View>
      {closed ? (
        <Text secondary>Comments are turned off for this site.</Text>
      ) : viewer ? (
        <Composer label="Add a comment" onSubmit={(b) => post(b)} />
      ) : (
        <Button title="Sign in to comment" variant="primary" onPress={() => router.push('/login')} />
      )}
      <Segmented
        label="Sort comments"
        value={sort}
        onChange={setSort}
        options={[
          { value: 'recent', label: 'Recent' },
          { value: 'top', label: 'Top' },
        ]}
      />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Comments" empty={list.items.length === 0} emptyTitle="No comments yet" emptyIcon="comment">
        <View style={{ gap: 4 }} accessibilityLabel="Comments">
          {rows.map((r) =>
            r.kind === 'more' ? (
              <View key={`more-${r.parentId}`} style={{ marginLeft: 48 }}>
                <TextButton title={loadingReplies === r.parentId ? 'Loading…' : r.label} onPress={() => void loadReplies(r.parentId)} />
              </View>
            ) : (
              <View key={r.comment.id} style={{ gap: 4 }}>
                <CommentItem
                  c={r.comment}
                  depth={r.depth}
                  ownerId={ownerId}
                  highlighted={highlight === r.comment.id}
                  editing={editing === r.comment.id}
                  onEdit={(on) => setEditing(on ? r.comment.id : null)}
                  onReply={() => setReplyTo(r.comment.parent_id ?? r.comment.id)}
                  onChanged={(n) => commit(applyEdited(state, n))}
                  onRemoved={(n) => commit(applyRemoved(state, n))}
                />
                {replyTo && r.depth === 0 && replyTo === r.comment.id ? (
                  <View style={{ marginLeft: 40 }}>
                    <Composer label={`Reply to ${r.comment.author?.display_name ?? 'comment'}`} onCancel={() => setReplyTo(null)} onSubmit={(b) => post(b, r.comment.id)} />
                  </View>
                ) : null}
              </View>
            ),
          )}
        </View>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
