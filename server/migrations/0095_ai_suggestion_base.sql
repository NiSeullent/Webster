-- 0095_ai_suggestion_base.sql — A10 W3 (ai): stale-apply protection for AI Mode suggestions (ADR-0870, A5.7).
-- A suggestion is computed against one working copy. `base_files` keeps, for every changed path, the SHA-256 and the
-- content of that path in that working copy (null = it did not exist). `files[].base_hash` (in the existing `files`
-- jsonb) is what clients compare before Apply; the base content is what `revalidateAiSuggestion` merges from.
-- `revalidated_from` marks suggestions produced by re-validation (no provider call: excluded from the daily quota).

ALTER TABLE ai_suggestions
  ADD COLUMN base_files       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(base_files) = 'array'),
  ADD COLUMN revalidated_from text REFERENCES ai_suggestions (id) ON DELETE SET NULL
    CHECK (revalidated_from IS NULL OR wid_valid(revalidated_from, 'aig_'));
