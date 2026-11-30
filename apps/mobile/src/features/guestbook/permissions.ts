/**
 * Guestbook permissions and moderation helpers (pure; tests/guestbook-permissions.test.mjs). They decide which
 * buttons the mobile guestbook shows; the server (A06 guestbook module) checks every operation again.
 */
import type { Schema } from '@webster/sdk';

type Guestbook = Schema<'Guestbook'>;
type Entry = Schema<'GuestbookEntry'>;
export type EntryStatus = Entry['status'];

export interface EntryPermissions {
  canApprove: boolean;
  canReject: boolean;
  canPin: boolean;
  canUnpin: boolean;
  canReply: boolean;
  canDelete: boolean;
  canReport: boolean;
}

/** Owner (server's `viewer.is_owner`): moderate, pin, reply, delete. Author: delete. Other signed-in viewers: report. */
export function entryPermissions(gb: Pick<Guestbook, 'viewer'>, e: Pick<Entry, 'author' | 'status' | 'pinned' | 'reply'>, viewerId: string | null | undefined): EntryPermissions {
  const owner = gb.viewer.is_owner;
  const author = Boolean(viewerId && e.author.id === viewerId);
  const published = e.status === 'approved';
  return {
    canApprove: owner && e.status !== 'approved',
    canReject: owner && e.status === 'pending',
    canPin: owner && published && !e.pinned,
    canUnpin: owner && published && e.pinned,
    canReply: owner && published && !e.reply,
    canDelete: owner || author,
    canReport: Boolean(viewerId) && !author,
  };
}

/** Published / Pending / Rejected tabs for the owner (listGuestbookEntries `status`); null for everyone else. */
export function statusTabs(gb: Pick<Guestbook, 'viewer' | 'pending_count'>): Array<{ value: EntryStatus; label: string }> | null {
  if (!gb.viewer.is_owner) return null;
  const n = gb.pending_count ?? 0;
  return [
    { value: 'approved', label: 'Published' },
    { value: 'pending', label: n > 0 ? `Pending (${n})` : 'Pending' },
    { value: 'rejected', label: 'Rejected' },
  ];
}

export type SettingsDraft = { moderation: Guestbook['moderation']; who_can_sign: Guestbook['who_can_sign']; allow_private: boolean; prompt: string };

export const MODERATION_OPTIONS: ReadonlyArray<{ value: Guestbook['moderation']; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'approval', label: 'Approve first' },
  { value: 'closed', label: 'Closed' },
];

export const WHO_OPTIONS: ReadonlyArray<{ value: Guestbook['who_can_sign']; label: string }> = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'followers', label: 'Followers' },
  { value: 'friends', label: 'Friends' },
];

/** updateGuestbookSettings body with only the changed fields (an empty prompt clears it). */
export function settingsPatch(gb: Pick<Guestbook, 'moderation' | 'who_can_sign' | 'allow_private' | 'prompt'>, d: SettingsDraft): Schema<'GuestbookSettingsUpdate'> {
  const out: Schema<'GuestbookSettingsUpdate'> = {};
  if (d.moderation !== gb.moderation) out.moderation = d.moderation;
  if (d.who_can_sign !== gb.who_can_sign) out.who_can_sign = d.who_can_sign;
  if (d.allow_private !== gb.allow_private) out.allow_private = d.allow_private;
  const prompt = d.prompt.trim() || null;
  if (prompt !== (gb.prompt ?? null)) out.prompt = prompt;
  return out;
}

/** `/guestbook/<id>` accepts a guestbook id, a user id (getUserGuestbook) or a site id (getSiteGuestbook). */
export function guestbookRouteKind(id: string): 'guestbook' | 'user' | 'site' | null {
  if (/^gbk_[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return 'guestbook';
  if (/^usr_[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return 'user';
  if (/^sit_[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return 'site';
  return null;
}
