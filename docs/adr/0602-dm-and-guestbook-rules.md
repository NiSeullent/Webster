# ADR 0602 — DM and guestbook behaviour details

- Status: Accepted
- Date: 2026-11-29
- Owner: A06 (dm, guestbook)
- Related: data-model.md §4.7, §4.8, §5.5, policy.CanDM / CanSignGuestbook / CanViewGuestbookEntry

## DM

1. **Direct conversations cannot be left** (`leaveConversation` → 422 `not_supported`); users archive or mute them.
   Groups: owner/admin manage title, avatar and members; admins cannot remove the owner; leaving as owner hands
   ownership to the oldest admin, else the oldest active member.
2. **Message requests**: a recipient in `requested` state can read (preview) but not send (403 `forbidden`,
   "accept first"), is not in `member_ids` of message events (no realtime, no push), sends no read receipts. Declining
   sets the membership `left`; the sender keeps an active conversation and is not told. In groups, members who need a
   request are added `requested` with their own request.
3. **Blocks**: in a direct conversation `policy.CanDM` runs on every send (`blocked` for the blocker, `not_found` for
   the blocked side); a direct conversation with a counterpart blocked in either direction is hidden (404, not
   listed). In groups messages by users blocked in either direction are filtered from the viewer's history and from
   realtime delivery; members' rows are filtered from `members`.
4. **History windows**: members added to a group see messages from the `member_added` system message on
   (`visible_from_message_id`). System messages (`created`, `member_added`, `member_removed`, `member_left`,
   `title_changed`) are real `messages` rows (kind `system`) so the timeline and realtime stay uniform.
5. **site_share** messages store a snapshot (`share_data`) at send time; rendering re-resolves the target per viewer
   (`dm.ShareTargets`): unavailable targets render `available: false` with empty title/description/image (the snapshot
   is never shown to viewers who lost access). Sending requires the sender to see the target (422 otherwise).
6. **Attachments**: uploads with purpose `message` (owner = sender) are attached with scope `message`; access is
   `dm.Reader.AssetVisibleTo` (policy.MessageAssetSource): active/requested members inside their history window of a
   non-deleted message, or the group avatar. Deleting the message drops the attachment rows, which revokes access.
   Assets in use cannot be deleted (`media.UsageChecker`).
7. **reportMessage** captures evidence through the `message` target resolver registered with moderation: the message
   and up to `include_context_messages` (≤ 20) preceding visible messages. Reporting one's own (or a system) message
   answers 409 `conflict` (the operation declares no 422).
8. **Read pointers** of other members are rendered only when both sides share read receipts (reciprocal).

## Guestbook

1. Provisioning: the registration provisioner `guestbook.user` (replaces the bootstrap one), the
   `guestbook-provision` consumer (`user.registered`, `site.created`, `site.published`) and lazily on access; profile
   sites answer with the owner's user guestbook.
2. Counters: `entry_count` = approved top-level live entries (public and private), `pending_count` = pending
   top-level entries; recomputed in the same transaction as each change.
3. The owner signing their own guestbook is approved immediately (even in approval mode). Replies require an approved
   entry (409 otherwise), one live reply per entry, inherit the entry's visibility. Pins: approved top-level entries,
   max 3 (serialised with `SELECT … FOR UPDATE` on the guestbook). Rejecting unpins.
4. Status transitions: approve from pending or rejected, reject from pending or approved; same status → 409.
5. Entry visibility is policy's `CanViewGuestbookEntry` (viewer ↔ owner and viewer ↔ author). Stage C (A10, ADR-0820)
   adopted the proposal: entries whose author and owner block each other (either direction) are hidden from third
   parties and anonymous visitors as well; they reappear after an unblock.
