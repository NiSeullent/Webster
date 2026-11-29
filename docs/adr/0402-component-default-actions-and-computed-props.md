# ADR 0402 — Component default actions, runtime-held component state and computed props

- Status: Accepted
- Date: 2026-11-29
- Owner: A02
- Answers: ADR-0001 §7 open question 3
- Spec: components.md §1 items 5–6, runtime.md §4.1, §6, §7

## Decision

1. **Default actions run in the runtime**, as ordinary handler runs with the same transaction, gesture gating,
   argument validation, throttle and re-entrancy guard as WIR handlers. The renderer only dispatches the primary event.

   | Component | Event | Default action | Follow-up event to the author |
   |---|---|---|---|
   | FollowButton | tap | `webster.follow`/`unfollow` (`userId: user`; omitted = owner) by current state | `change { following }` |
   | ShareButton | tap | `share site|page|story|url` (url → https only) | `shared { completed }` |
   | ReactionBar | react `{ kind }` | `webster.react { kind, target }` | — |
   | GuestbookWidget | tap / `sign { message, private? }` | `webster.guestbook.open` / `webster.guestbook.sign` | `signed { entryId }` |
   | CommentsWidget | tap | `webster.comment.open { target }` | — |
   | StoryRing | tap | `webster.story.open { userId: user }` | — |
   | NextHint | tap | `navigate next` | — |
   | Link | tap | `open href` (URL policy) or `navigate page` | — |
   | RichText | link `{ url }` | `open url` | — |
   | SocialLinks | open `{ url, kind }` | `open url` | — |
   | BuyButton | tap | `webster.cart.add { productId, quantity, variantId? }` | `added { quantity, itemCount }` |
   | BookingButton | tap | `webster.booking.request { serviceId, slot? }` | `requested { status }` |
   | Form | submit | `webster.form.submit { formId: id, fields: $event.values }` + toast | — |

   An author `on <primary event>` replaces the default action entirely (components.md §1.6).
2. **Form values are collected by the runtime** from the latest committed tree: every TextField/TextArea/Toggle/
   Checkbox/Select/Slider with a valid `name` under the Form (nested Forms excluded). Required-but-empty fields block the
   submit and get `error` = localized "required" until the next attempt. `formId` must be in `manifest.forms`
   (`invalid_args` otherwise). `Form(submitLabel:)` appends a runtime `Button` child with key `submit`.
3. **Bindable props are always runtime-held.** `bind` → state target; explicit expression → controlled by the author;
   neither → an uncontrolled `ui` cell keyed by identity path (Tabs.selected, AccordionItem.open, Sheet.open, input
   values). Renderers are therefore stateless for these (R-1.3) and both platforms behave identically. Accordion with
   `multiple: false` closes its siblings in the same transaction. Non-selected `Tab` panels are not evaluated.
4. **Computed props** (added by the runtime; keys never start with `$`): `FollowButton.following/busy`,
   `ReactionBar.active/counts`, `CommentsWidget.count`, `GuestbookWidget.entries/busy`, `ProfileHeader.verified`
   (only if the host confirms), `PageIndicator.pageIndex/pageCount`, `NextHint.hidden/label`, `Button.loading`
   (while its handler awaits), `BuyButton/BookingButton.busy`, `Countdown.target` (epoch ms), `Link.external/linkHref`
   (link-shim URL), `Tab.index/selected`, `Tag.toggle`, `Video.autoplayAllowed`, `RichText.ast`, `Image/Avatar.alt`
   (asset default), `error` on required form fields, `EmptyState.boundary` (error boundary placeholder).
   `Section` without padding props gets `paddingX = $space.gutter`, `paddingY = $space.section` (`gutter` for
   `fill: viewport`).
5. **Social data** has no PlatformHost method in host.ts; the runtime accepts an optional `social: SocialSource`
   (`get(): { reactions?, viewerReaction?, commentCount?, guestbookEntries?, verified? }`, `subscribe?`) in
   `createRuntime`. Without it the widgets render without counts. No contract file changes.

## Consequences

Social components "just work" with a PlatformHost; hosts that load engagement data pass a `SocialSource`. Integrators
(A05/A06) can supply counts without touching renderers.
