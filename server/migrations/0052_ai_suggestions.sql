-- 0052_ai_suggestions.sql — A07b (ai): Studio AI Mode proposals (ADR-0653).
-- One row per createAiSuggestion call: the request, the provider that answered, every validation attempt and the
-- final full-file patch. Rows are the per-user quota ledger too (count per user per UTC day). A suggestion never
-- changes the project by itself: `applied` only records that the user clicked Apply in Studio.

CREATE TABLE ai_suggestions (
  id             text PRIMARY KEY CHECK (wid_valid(id, 'aig_')),
  site_id        text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  user_id        text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status         text NOT NULL CHECK (status IN ('ready', 'rejected', 'applied', 'discarded')),
  prompt         text NOT NULL CHECK (length(prompt) BETWEEN 1 AND 2000),
  summary        text NOT NULL DEFAULT '' CHECK (length(summary) <= 500),
  provider       text NOT NULL CHECK (length(provider) BETWEEN 1 AND 40),
  model          text CHECK (model IS NULL OR length(model) <= 120),
  is_llm         boolean NOT NULL,
  -- [{path, content|null, change}] — full new contents of the changed files
  files          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(files) = 'array'),
  diagnostics    jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(diagnostics) = 'array'),
  attempts       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attempts) = 'array'),
  base_revision  bigint CHECK (base_revision IS NULL OR base_revision >= 0),
  input_tokens   integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens  integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  CHECK ((status IN ('applied', 'discarded')) = (decided_at IS NOT NULL))
);

CREATE INDEX ai_suggestions_site ON ai_suggestions (site_id, created_at DESC, id DESC);
CREATE INDEX ai_suggestions_quota ON ai_suggestions (user_id, created_at);
