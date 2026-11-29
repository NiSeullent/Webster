# ADR-0836: AI Mode — secret redaction and the review of its gates

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (Stage C, area S3)
- Refines: ADR-0653 (Studio AI Mode)

## Context

Master Order Art. 5 requires that AI output never publishes or modifies an operational site without explicit user
approval; Art. 9 requires secrets to stay secret. A10 reviewed `server/internal/ai` and the Studio client:

- Generation never writes: no working-copy save, version, build or publication is created (lifecycle test, real DB);
  the "applied" decision only records the user's choice — the Studio client applies the files to its unsaved
  working copy after the user reviewed the diff; publishing remains a separate, explicit action.
- Every answer, whatever the provider was told (including instructions planted in project comments), passes the
  same gates: output (project paths only, sizes, UTF-8, entry present, something changed) → server security checks →
  the sandboxed compile with its parse/types/security/viewport stages (new viewport/security warnings fail).
- The local provider is deterministic.
- **Finding:** provider errors were logged with the full SDK error, which embeds the upstream response body and URL.
  A gateway behind `WEBSTER_AI_BASE_URL` that echoes request headers (a test stub does) put `WEBSTER_AI_API_KEY`
  into the server log.

## Decision

`AnthropicProvider` redacts its API key from every error it returns (`[redacted]`, original kept for
`errors.Is/As`), so neither logs nor responses can carry it. Tests: `TestAnthropicKeyNeverInErrors` (stub echoing
`X-Api-Key` in a 401), `TestLocalProviderDeterministic`, `TestPromptInjectedAnswersStillGated` (paths outside the
project, scripts, `javascript:` links incl. escaped forms, invented platform actions, no-op answers).

## Consequences

The 503 response to the user was already generic; operators now get the same diagnostic value without the secret.
