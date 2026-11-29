# ADR 0847 — End card follow state

- Status: Accepted
- Date: 2026-11-29

## Context

The Standalone/Embed end card of `@webster/viewport` always offered "Follow", also to viewers who already follow the
owner and to the owner on their own site; the action was idempotent, so pressing it only toasted "Following …".

## Decision

- `ViewportHostProps.endCardFollow?: 'follow' | 'following' | 'hidden'` (web and native; default `follow`) and
  `EndCardContext.follow`. `following` renders a pressed button labelled "Following" / "팔로잉" (`aria-pressed`,
  native `accessibilityState.selected`) whose activation reports the new action `unfollow`; `hidden` renders no follow
  button. `onEndCardAction` takes `EndCardAction = 'follow' | 'unfollow' | 'share'`.
- The web and mobile Standalone players derive the state from `PublicSite.viewer` (`is_owner` → hidden,
  `following_owner`), invoke `webster.follow` / `webster.unfollow` and update it from the action result.

## Consequences

Additive API of `@webster/viewport` (exports `DefaultEndCard`, `NativeEndCard`, `EndCardAction`, `EndCardFollow`).
Tests: `packages/viewport/test/native/endcard-follow.test.tsx`.
