'use client';
import Link from 'next/link';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Avatar, Badge, Button, SegmentedControl, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { timeAgo } from '../common/format';
import { ReportSheet } from '../moderation/ReportSheet';
import { REACTIONS } from './ReactionBar';
import s from './engage.module.css';

export type CommentTarget = { target_type: Schema<'EngageTargetType'>; target_id: string };
type Comment = Schema<'Comment'>;

function Composer({ placeholder, onSubmit, autoFocus, onCancel }: { placeholder: string; onSubmit: (body: string) => Promise<boolean>; autoFocus?: boolean; onCancel?: () => void }) {
  const [body, setBody] = useState('');
  const [pending, setPending] = useState(false);
  return (
    <form
      className={s.composer}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!body.trim()) return;
        setPending(true);
        const ok = await onSubmit(body.trim());
        setPending(false);
        if (ok) setBody('');
      }}
    >
      <TextArea label={placeholder} hideLabel placeholder={placeholder} rows={2} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} autoFocus={autoFocus} />
      <div className={s.composerActions}>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" variant="primary" disabled={!body.trim()} loading={pending}>
          Post
        </Button>
      </div>
    </form>
  );
}

function CommentItem({ c, siteOwnerId, onChanged, onRemoved, onReply, isReply }: {
  c: Comment;
  siteOwnerId?: string;
  onChanged: (c: Comment) => void;
  onRemoved: (c: Comment) => void;
  onReply?: (c: Comment) => void;
  isReply?: boolean;
}) {
  const { viewer } = useSession();
  const toast = useToast();
  const [replies, setReplies] = useState<Comment[] | null>(null);
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reporting, setReporting] = useState(false);
  const liked = c.viewer_reactions.includes('like');
  const isAuthor = Boolean(viewer && c.author && viewer.id === c.author.id);
  const isOwner = Boolean(viewer && siteOwnerId && viewer.id === siteOwnerId);

  async function run<T>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> {
    try {
      const r = await fn();
      if (ok) toast({ message: ok, tone: 'success' });
      return r;
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
      return undefined;
    }
  }

  async function loadReplies() {
    const page = await run(() => browserApi().call('listCommentReplies', { path: { commentId: c.id }, query: { limit: 50 } }));
    if (page) setReplies(page.items);
  }

  const name = c.author?.display_name ?? (c.deleted ? 'Deleted' : 'Unknown');
  return (
    <li className={s.comment} data-comment-id={c.id}>
      <Avatar name={name} src={c.author?.avatar?.url} size={isReply ? 24 : 32} />
      <div className={s.commentBody}>
        <div className={s.commentHead}>
          {c.author ? (
            <Link href={`/u/${c.author.id}`} className={s.author}>
              {c.author.display_name}
            </Link>
          ) : (
            <span className={s.author}>{name}</span>
          )}
          <time className={s.muted} dateTime={c.created_at}>
            {timeAgo(c.created_at)}
          </time>
          {c.edited_at && <span className={s.muted}>edited</span>}
          {c.pinned && <Badge tone="accent">Pinned</Badge>}
        </div>
        {c.deleted ? (
          <p className={s.tombstone}>Comment deleted</p>
        ) : editing ? (
          <Composer
            placeholder="Edit comment"
            autoFocus
            onCancel={() => setEditing(false)}
            onSubmit={async (body) => {
              const r = await run(() => browserApi().call('editComment', { path: { commentId: c.id }, body: { body } }));
              if (r) {
                onChanged(r);
                setEditing(false);
              }
              return Boolean(r);
            }}
          />
        ) : (
          <p className={s.text}>{c.body}</p>
        )}
        {!c.deleted && (
          <div className={s.commentTools}>
            <button
              type="button"
              className={s.tool}
              aria-pressed={liked}
              aria-label={`Like comment${c.reaction_count ? `, ${c.reaction_count}` : ''}`}
              onClick={async () => {
                if (!viewer) return toast({ message: 'Sign in to react.', tone: 'info' });
                const r = await run(() => browserApi().call('react', { body: { target_type: 'comment', target_id: c.id, kind: 'like', op: 'toggle' } }));
                if (r) {
                  onChanged({ ...c, reaction_count: r.summary.total, viewer_reactions: r.summary.viewer_kinds });
                }
              }}
            >
              <span aria-hidden>{REACTIONS[0]!.emoji}</span> {c.reaction_count > 0 ? c.reaction_count : ''}
            </button>
            {viewer && (
              <button type="button" className={s.tool} onClick={() => (onReply ? onReply(c) : setReplying((x) => !x))}>
                Reply
              </button>
            )}
            {isAuthor && (
              <button type="button" className={s.tool} onClick={() => setEditing(true)}>
                Edit
              </button>
            )}
            {isOwner && !isReply && (
              <button
                type="button"
                className={s.tool}
                onClick={async () => {
                  // 204 responses: resolve true so success is distinguishable from run()'s undefined-on-failure.
                  const ok = await run(async () => {
                    await (c.pinned ? browserApi().call('unpinComment', { path: { commentId: c.id } }) : browserApi().call('pinComment', { path: { commentId: c.id } }));
                    return true;
                  }, c.pinned ? 'Unpinned' : 'Pinned');
                  if (ok) onChanged({ ...c, pinned: !c.pinned });
                }}
              >
                {c.pinned ? 'Unpin' : 'Pin'}
              </button>
            )}
            {(isAuthor || isOwner) && (
              <button
                type="button"
                className={s.tool}
                onClick={async () => {
                  if (!window.confirm('Delete this comment?')) return;
                  const ok = await run(async () => {
                    await browserApi().call('deleteComment', { path: { commentId: c.id } });
                    return true;
                  }, 'Comment deleted');
                  if (ok) onRemoved(c);
                }}
              >
                Delete
              </button>
            )}
            {viewer && !isAuthor && (
              <button type="button" className={s.tool} aria-label={`Report comment by ${name}`} onClick={() => setReporting(true)}>
                Report
              </button>
            )}
          </div>
        )}
        {reporting && <ReportSheet open onClose={() => setReporting(false)} target={{ target_type: 'comment', target_id: c.id }} subject={`${name}’s comment`} />}
        {!isReply && c.reply_count > 0 && replies === null && (
          <button type="button" className={s.tool} onClick={() => void loadReplies()}>
            View {c.reply_count} {c.reply_count === 1 ? 'reply' : 'replies'}
          </button>
        )}
        {!isReply && replying && (
          <Composer
            placeholder={`Reply to ${name}`}
            autoFocus
            onCancel={() => setReplying(false)}
            onSubmit={async (body) => {
              const r = await run(() => browserApi().call('createComment', { body: { target_type: c.target_type, target_id: c.target_id, body, parent_id: c.id } }));
              if (r) {
                setReplies((xs) => [...(xs ?? []), r]);
                onChanged({ ...c, reply_count: c.reply_count + 1 });
                setReplying(false);
              }
              return Boolean(r);
            }}
          />
        )}
        {!isReply && replies && replies.length > 0 && (
          <ul className={s.replies} aria-label={`Replies to ${name}`}>
            {replies.map((r) => (
              <CommentItem
                key={r.id}
                c={r}
                isReply
                siteOwnerId={siteOwnerId}
                onReply={() => setReplying(true)}
                onChanged={(n) => setReplies((xs) => (xs ?? []).map((x) => (x.id === n.id ? n : x)))}
                onRemoved={(n) => {
                  setReplies((xs) => (xs ?? []).filter((x) => x.id !== n.id));
                  onChanged({ ...c, reply_count: Math.max(0, c.reply_count - 1) });
                }}
              />
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

/**
 * Comments of a site / page / story with one level of replies (listComments, listCommentReplies, createComment,
 * editComment, deleteComment, pinComment). Pinned comments come first; the site owner can pin and delete.
 */
export function CommentsPanel({ target, siteOwnerId }: { target: CommentTarget; siteOwnerId?: string }) {
  const { viewer } = useSession();
  const toast = useToast();
  const [sort, setSort] = useState<'recent' | 'top'>('recent');
  const list = useCursorList('listComments', { query: { ...target, sort } });
  return (
    <div className={s.picker}>
      {viewer ? (
        <Composer
          placeholder="Add a comment"
          onSubmit={async (body) => {
            try {
              const c = await browserApi().call('createComment', { body: { ...target, body } });
              list.setItems((xs) => [c, ...xs]);
              return true;
            } catch (e) {
              toast({ message: errorMessage(e), tone: 'danger' });
              return false;
            }
          }}
        />
      ) : (
        <p className={s.muted}>
          <Link href="/login">Sign in</Link> to comment.
        </p>
      )}
      <div className={s.sortRow}>
        <SegmentedControl
          label="Sort comments"
          value={sort}
          onChange={setSort}
          options={[
            { value: 'recent', label: 'Recent' },
            { value: 'top', label: 'Top' },
          ]}
        />
      </div>
      <QueryState
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        feature="Comments"
        empty={list.items.length === 0}
        emptyState={{ icon: 'comment', title: 'No comments yet', description: 'Be the first to say something.' }}
      >
        <ul className={s.comments} aria-label="Comments">
          {list.items.map((c) => (
            <CommentItem
              key={c.id}
              c={c}
              siteOwnerId={siteOwnerId}
              onChanged={(n) => list.setItems((xs) => xs.map((x) => (x.id === n.id ? n : x)))}
              onRemoved={(n) => list.setItems((xs) => (n.reply_count > 0 ? xs.map((x) => (x.id === n.id ? { ...x, deleted: true, body: '', author: null } : x)) : xs.filter((x) => x.id !== n.id)))}
            />
          ))}
        </ul>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </div>
  );
}

/** Comments in a bottom sheet (phones) / dialog (desktop). */
export function CommentsSheet({ open, onClose, target, siteOwnerId, title = 'Comments' }: { open: boolean; onClose: () => void; target: CommentTarget; siteOwnerId?: string; title?: string }) {
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      {open && <CommentsPanel target={target} siteOwnerId={siteOwnerId} />}
    </Sheet>
  );
}
