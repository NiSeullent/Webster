# ADR 0870 — AI suggestion staleness and re-validation

- Status: Accepted
- Date: 2026-11-29
- Requirement: Master Order Art. 5 ("AI가 생성한 코드는 반드시 파싱, 타입 검사, 보안 검사, 뷰포트 검사 및 컴파일을 통과해야
  한다", "사용자 승인 없이 운영 사이트를 수정하거나 발행하지 마라"), conformance gap A5.7.

## Context

`createAiSuggestion` validates a full-file patch against the working copy it was given (ADR-0653). The client applied
that patch whenever the user pressed Apply, even after the user had edited the same files: whole-file contents
silently reverted those edits, and the combination that ended up in the project (patch + later edits) was never
validated. `base_revision` was informative only and is usually null.

## Decision

1. **Per-file base hashes.** Every changed file of a suggestion carries `base_hash` — SHA-256 (hex) of that path's
   UTF-8 content in the working copy the change was computed against, `null` when the path did not exist
   (`AiSuggestionFile.base_hash`, required, nullable). The server also keeps the base *content* of the changed paths
   (`ai_suggestions.base_files`, migration 0095, never served) for re-validation.
2. **Stale apply is refused, client and server.** `applySuggestion` (studio-core) compares the hashes with the editor's
   working copy and returns `{ ok: false, reason: 'stale', paths }` without touching it. `decideAiSuggestion` with
   `applied` compares the base hashes with `current_files` (the client's hashes, unsaved edits included) or, when
   omitted, with the stored working copy, and answers **409 `stale`** (`details.paths`; new `ErrorCode`) without
   recording anything. Rows stored before 0095 (modified files without a base hash) are not checked.
3. **Re-validate or regenerate — the user decides.** `revalidateAiSuggestion` three-way merges the suggestion's change
   (base → result, line based) onto the current working copy and runs the full validation again (output → parse →
   types → security → viewport → sandboxed compile). It creates a *new* suggestion (`revalidated_from`, fresh base
   hashes) that the user reviews and applies explicitly; the stale one becomes `discarded`. Overlapping edits are
   409 `conflict` (`details.paths`): the client offers Regenerate (a new `createAiSuggestion` with the same prompt on
   the current copy). Re-validation calls no provider and is not counted against the daily quota.
4. Nothing writes project files on the server; the client applies the reviewed patch through the editor, as before.

## Consequences

- The applied combination is always one the server validated. The user's later edits are never silently reverted.
- A pending review survives mode switches and reloads (the client remembers the suggestion id and re-reads it with
  `getAiSuggestion`).
- Tests: `server/internal/ai/stale_test.go`, `merge_test.go`; `packages/studio-core/test/ai-preview.test.ts`;
  `apps/web/tests/studio/w3.spec.ts` (headline A → B, Apply is stale, re-validate keeps B and adds the section).
