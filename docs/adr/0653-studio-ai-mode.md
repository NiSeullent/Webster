# ADR-0653: Studio AI Mode — server module `ai`, providers, validation pipeline

- Status: Accepted
- Date: 2026-11-29
- Owner: A07b
- Related: Master Order Art. 5 (one project, one AST, three modes), ADR-0650/0651 (CLI contract, compile sandbox),
  ADR-0652 (sites), server-modules.md §2.6/§2.7, ADR-0654 (Studio editor state)

## Context

AI Mode must turn requests such as "create a site about…", "make page 2 more minimal" or "add a product section"
into changes of the user's Webster View project. Model output is untrusted: it must never reach the project, a
version or a publication without validation and without the user's explicit Apply. The container has no API key, so
the default must be useful without an LLM, and the LLM integration must be testable offline.

## Decision

1. **Module `server/internal/ai`** (A07 registry block) owns table `ai_suggestions` (migration 0052) and routes
   `getAiStatus`, `createAiSuggestion`, `listAiSuggestions`, `getAiSuggestion`, `decideAiSuggestion` (additive OpenAPI
   operations, tag `studio`). Server-only id prefix `aig_`.
2. **It never changes a project.** A suggestion is a stored full-file patch (`files[]` with `added|modified|deleted`).
   The client shows a diff and, on Apply, applies the patch to its editor state (one undoable `ai` transaction) and
   saves it through the ordinary file API (autosave). `decideAiSuggestion` only records `applied`/`discarded`
   (audited `ai.apply` / `ai.discard`). The module has no code path to `saveVersion`, `publishSite` or
   `putSiteFile`; tests assert that no file revision, version, build or publication appears.
3. **Provider interface** (`Provider`: `Name/Model/IsLLM/Label/Generate`), selected by `WEBSTER_AI_PROVIDER`:
   - `local` (default): `LocalProvider`, deterministic and rule-based (English + Korean patterns): create a site about
     a topic (kind and theme from keywords), add a product/contact/gallery/FAQ/testimonials/about section (to the
     focused page, or a new page on repair rounds), make page N / this page more minimal (removes decorative
     elements, increases spacing), switch the design theme, rename the site. It edits source with a small
     string/comment-aware scanner (the compiler is TypeScript; everything is re-validated anyway). Unrecognised
     requests return an explanation (status `rejected`), never a guess. Its `Label()` and `is_llm: false` make the UI
     say "Not an LLM".
   - `anthropic`: `AnthropicProvider` with the official Anthropic Go SDK (`github.com/anthropics/anthropic-sdk-go`
     **v1.84.0** — every v2 release requires Go ≥ 1.25 while the server is pinned to Go 1.24; v1.84 has the same
     Messages API surface used here). Default model `claude-opus-5-5` (`WEBSTER_AI_MODEL`), key from
     `WEBSTER_AI_API_KEY`, endpoint override `WEBSTER_AI_BASE_URL`. Streaming Messages request (accumulated),
     `max_tokens` 32 000, adaptive thinking left at the model default (Claude Opus 5.5 always thinks; `thinking` is
     not sent), `output_config.effort: high`, server-side refusal fallbacks (`fallbacks: "default"`, beta
     `server-side-fallback-2026-07-01`); a final `refusal` stop reason is an attempt failure, never content. The
     stable system prompt (role + `prompt_language.md` + the generated component registry `prompt_components.txt`,
     63 components) carries `cache_control: ephemeral`. Output format: `<summary>…</summary>` plus one
     `<file path="…">full content</file>` per changed file (no JSON escaping of source code). Repair rounds continue
     the same conversation (the previous assistant message unchanged, then a user message with the diagnostics).
     Tested against an HTTP stub of the streaming Messages API (request shape, headers, repair conversation,
     refusal, malformed answers, API errors).
4. **Validation pipeline** (`Validate`), in order, for every provider answer:
   `output` (paths are valid project paths, ≤ 512 KiB/file, ≤ 500 files and 5 MiB, UTF-8, entry kept, something
   changed) → server-side **security** defence in depth (dangerous URL schemes at the start of string literals,
   Trojan-Source bidi characters) → **sandboxed compile** of the merged project with the project's live asset
   bindings, through the compile module's `Sandbox` type (own instance, 2 workers, same isolation as ADR-0651; no
   `site_builds` row is created) → classification of the compiler diagnostics: `parse` (WV1/WV2), `types`
   (WV3/WV40/WV41/WV44), `security` (WV43), `viewport` (WV42), `compile` (WV5/WV6/WV0 and sandbox failures). Errors
   always fail; **new** WV42xx/WV43xx *warnings* fail too (a warning already present in the unchanged project — the
   baseline — is tolerated). The first failing stage is reported.
5. **Repair loop**: up to `WEBSTER_AI_MAX_ATTEMPTS` (default 3) rounds; each failed round feeds stage and
   diagnostics back (`GenerateRequest.Previous`). Every round is recorded in `attempts[]`
   (`number, ok, stage, error_count, codes`). Result `ready` (patch + remaining non-blocking diagnostics) or
   `rejected` (no files; diagnostics of the last round).
6. **Limits**: rate class `compile` (30/min) on `createAiSuggestion`; per-user daily quota
   `WEBSTER_AI_DAILY_QUOTA` (default 50, counted on `ai_suggestions` per UTC day; `getAiStatus` reports it; 422
   `quota_exceeded` with `details.daily_limit/resets_at`). A provider outage is 503 `unavailable` and is not stored
   (does not consume quota). Overall timeout `WEBSTER_AI_TIMEOUT` (120 s). Ownership: `sites.Reader` + `CanEditSite`
   (404 for others). Prompts are personal data: exporter `ai` (data export ZIP); rows cascade with the user/site.
7. **Input**: the client sends its current working copy (`files`, unsaved edits included) or nothing (the stored
   working copy via `compile.Sites.WorkingCopy`), plus `focus_page` and informative `base_revision`.

## Consequences

- AI output is exactly as trustworthy as any other source: the same compiler and sandbox decide.
- The local provider makes AI Mode usable (and E2E-testable) without a key, and is honestly labelled.
- Upgrading the server to Go ≥ 1.25 allows moving to SDK v2 without changing the provider interface.
