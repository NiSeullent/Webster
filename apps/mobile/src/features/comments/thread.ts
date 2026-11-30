/**
 * Comment-thread model (pure; tests/comment-thread.test.mjs). Comments have one level of replies (the server attaches
 * replies to replies to the root, depth ≤ 1). The screen keeps `{ top, replies, cursors }`, loads replies lazily with
 * listCommentReplies ("View N replies", one cursor page per tap: `repliesQuery` / `withRepliesPage`) and renders
 * `buildThread()` rows. Permissions mirror the server rules
 * (engage module): authors edit and delete their comments; the site owner pins top-level comments and deletes any.
 * The server re-checks every operation.
 */
import type { Schema } from '@webster/sdk';

export type Comment = Schema<'Comment'>;
type CommentLike = Pick<Comment, 'id' | 'parent_id' | 'author' | 'deleted' | 'pinned' | 'reply_count' | 'created_at' | 'body'>;

export interface ThreadState<C extends CommentLike = Comment> {
  /** Top-level comments in server order (newest / top first). */
  top: C[];
  /** Loaded replies per root comment id, oldest first. */
  replies: Record<string, C[]>;
  /**
   * listCommentReplies cursor per root comment id: absent = no page loaded yet, a string = the next page's cursor,
   * null = every reply is loaded (the server returned `next_cursor: null`).
   */
  cursors?: Record<string, string | null>;
}

export type ThreadRow<C extends CommentLike = Comment> =
  | { kind: 'comment'; comment: C; depth: 0 | 1 }
  | { kind: 'more'; parentId: string; remaining: number; label: string };

export function emptyThread<C extends CommentLike = Comment>(): ThreadState<C> {
  return { top: [], replies: {} };
}

const byTime = <C extends CommentLike>(a: C, b: C) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);

/** Groups a flat list (top-level comments and replies mixed) by root comment. */
export function groupReplies<C extends CommentLike>(items: C[]): ThreadState<C> {
  const top: C[] = [];
  const replies: Record<string, C[]> = {};
  for (const c of items) {
    if (c.parent_id) (replies[c.parent_id] ??= []).push(c);
    else top.push(c);
  }
  for (const k of Object.keys(replies)) replies[k]!.sort(byTime);
  return { top, replies };
}

export function withTop<C extends CommentLike>(s: ThreadState<C>, top: C[]): ThreadState<C> {
  return { ...s, top };
}

/** Replaces the loaded replies of `parentId` (a listCommentReplies page). */
export function withReplies<C extends CommentLike>(s: ThreadState<C>, parentId: string, replies: C[]): ThreadState<C> {
  const seen = new Set<string>();
  const merged = [...replies].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))).sort(byTime);
  return { ...s, replies: { ...s.replies, [parentId]: merged } };
}

/** listCommentReplies query for the next "View N replies" tap: the stored cursor once a page is loaded. */
export function repliesQuery<C extends CommentLike>(s: ThreadState<C>, parentId: string, limit = 50): { limit: number; cursor?: string } {
  const cursor = s.cursors?.[parentId];
  return typeof cursor === 'string' ? { limit, cursor } : { limit };
}

/** Appends a listCommentReplies page to the loaded replies of `parentId` (deduped) and keeps its `next_cursor`. */
export function withRepliesPage<C extends CommentLike>(s: ThreadState<C>, parentId: string, page: { items: C[]; next_cursor: string | null }): ThreadState<C> {
  const next = withReplies(s, parentId, [...(s.replies[parentId] ?? []), ...page.items]);
  return { ...next, cursors: { ...s.cursors, [parentId]: page.next_cursor } };
}

/** "View 3 replies" / "View 1 more reply"; null when every reply is loaded. */
export function repliesLabel(total: number, loaded: number): string | null {
  const remaining = Math.max(0, total - loaded);
  if (remaining === 0) return null;
  return `View ${remaining} ${loaded > 0 ? 'more ' : ''}${remaining === 1 ? 'reply' : 'replies'}`;
}

/** Render rows: pinned comments first (stable), each followed by its loaded replies and a "View N replies" row. */
export function buildThread<C extends CommentLike>(s: ThreadState<C>): ThreadRow<C>[] {
  const ordered = [...s.top.filter((c) => c.pinned), ...s.top.filter((c) => !c.pinned)];
  const rows: ThreadRow<C>[] = [];
  for (const c of ordered) {
    rows.push({ kind: 'comment', comment: c, depth: 0 });
    const loaded = s.replies[c.id] ?? [];
    for (const r of loaded) rows.push({ kind: 'comment', comment: r, depth: 1 });
    // The server said there are no more pages: hidden or removed replies keep reply_count higher than what loads.
    const label = s.cursors?.[c.id] === null ? null : repliesLabel(c.reply_count, loaded.length);
    if (label) rows.push({ kind: 'more', parentId: c.id, remaining: c.reply_count - loaded.length, label });
  }
  return rows;
}

/** A new comment (createComment): top-level goes first, a reply goes after its siblings and bumps the count. */
export function applyCreated<C extends CommentLike>(s: ThreadState<C>, c: C): ThreadState<C> {
  if (!c.parent_id) return s.top.some((x) => x.id === c.id) ? s : { ...s, top: [c, ...s.top] };
  const pid = c.parent_id;
  const existing = s.replies[pid] ?? [];
  if (existing.some((x) => x.id === c.id)) return s;
  return {
    ...s,
    top: s.top.map((x) => (x.id === pid ? { ...x, reply_count: x.reply_count + 1 } : x)),
    replies: { ...s.replies, [pid]: [...existing, c] },
  };
}

/** An edited comment (editComment response) replaces the old one wherever it is. */
export function applyEdited<C extends CommentLike>(s: ThreadState<C>, c: C): ThreadState<C> {
  if (!c.parent_id) return { ...s, top: s.top.map((x) => (x.id === c.id ? c : x)) };
  const pid = c.parent_id;
  return { ...s, replies: { ...s.replies, [pid]: (s.replies[pid] ?? []).map((x) => (x.id === c.id ? c : x)) } };
}

export function applyPinned<C extends CommentLike>(s: ThreadState<C>, id: string, pinned: boolean): ThreadState<C> {
  return { ...s, top: s.top.map((x) => (x.id === id ? { ...x, pinned } : x)) };
}

/**
 * A deleted comment (deleteComment): a reply disappears and its root's count drops; a top-level comment with replies
 * becomes a tombstone (the server keeps it so the replies stay attached); without replies it disappears.
 */
export function applyRemoved<C extends CommentLike>(s: ThreadState<C>, c: C): ThreadState<C> {
  if (c.parent_id) {
    const pid = c.parent_id;
    return {
      ...s,
      top: s.top.map((x) => (x.id === pid ? { ...x, reply_count: Math.max(0, x.reply_count - 1) } : x)),
      replies: { ...s.replies, [pid]: (s.replies[pid] ?? []).filter((x) => x.id !== c.id) },
    };
  }
  const cur = s.top.find((x) => x.id === c.id) ?? c;
  if (cur.reply_count > 0) return { ...s, top: s.top.map((x) => (x.id === c.id ? { ...x, deleted: true, body: '', author: null, pinned: false } : x)) };
  const { [c.id]: _gone, ...replies } = s.replies;
  return { ...s, top: s.top.filter((x) => x.id !== c.id), replies };
}

export interface CommentPermissions {
  canReply: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canPin: boolean;
  canReport: boolean;
}

const NONE: CommentPermissions = { canReply: false, canEdit: false, canDelete: false, canPin: false, canReport: false };

/** What the viewer may do with a comment; `siteOwnerId` is the owner of the site the comment belongs to. */
export function commentPermissions(c: CommentLike, viewerId: string | null | undefined, siteOwnerId: string | null | undefined): CommentPermissions {
  if (!viewerId || c.deleted) return NONE;
  const author = Boolean(c.author && c.author.id === viewerId);
  const owner = Boolean(siteOwnerId && siteOwnerId === viewerId);
  return {
    canReply: true,
    canEdit: author,
    canDelete: author || owner,
    canPin: owner && !c.parent_id,
    canReport: !author,
  };
}
