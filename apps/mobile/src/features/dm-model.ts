/**
 * DM routes and group/message rules (pure; tests/dm-model.test.mjs). The server (A06 dm module) enforces the same
 * rules; these only decide which controls the mobile screens show.
 */
export type MemberRole = 'owner' | 'admin' | 'member';
type MemberState = 'active' | 'requested' | 'left' | 'removed';

/** `webster.dm.open` / profile "Message": the new-message screen with the user pre-selected and an optional draft. */
export function dmComposeRoute(userId: string, draft?: string | null): string {
  const d = draft?.trim() ? `&draft=${encodeURIComponent(draft)}` : '';
  return `/messages/new?user=${encodeURIComponent(userId)}${d}`;
}

/** One person and no name → a direct conversation; otherwise a group (createConversation `kind`). */
export function conversationKind(userIds: readonly string[], title: string): 'direct' | 'group' {
  return userIds.length === 1 && !title.trim() ? 'direct' : 'group';
}

export function toggleSelection(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

const RANK: Record<MemberRole, number> = { member: 0, admin: 1, owner: 2 };

/** Owners and admins rename the group and add people. */
export function canManageGroup(role: MemberRole): boolean {
  return role !== 'member';
}

/** removeConversationMember: only someone of a higher rank, only active or invited members, never yourself (Leave). */
export function canRemoveMember(viewerRole: MemberRole, target: { role: MemberRole; state: MemberState }, isSelf: boolean): boolean {
  if (isSelf || viewerRole === 'member') return false;
  if (target.state !== 'active' && target.state !== 'requested') return false;
  return RANK[viewerRole] > RANK[target.role];
}

/** Long-press actions on a message bubble. */
export function messageActions(m: { kind: string; deleted: boolean; sender: { id: string } | null }, meId: string | null | undefined): Array<'report' | 'delete'> {
  if (!meId || m.deleted || m.kind === 'system' || !m.sender) return [];
  return m.sender.id === meId ? ['delete'] : ['report'];
}

export type ConversationMenuItem = 'members' | 'mute' | 'unmute' | 'archive' | 'unarchive';

/** The conversation header's "Options" menu (shown through `showActions`, which keeps Cancel on Android). */
export function conversationMenu(cv: { kind: string; viewer: { muted: boolean; archived: boolean } }): ConversationMenuItem[] {
  return [...(cv.kind === 'group' ? (['members'] as const) : []), cv.viewer.muted ? 'unmute' : 'mute', cv.viewer.archived ? 'unarchive' : 'archive'];
}
