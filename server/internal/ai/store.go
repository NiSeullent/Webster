package ai

import (
	"context"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/db"
)

const suggestionCols = `id, site_id, user_id, status, prompt, summary, provider, model, is_llm, files, diagnostics, attempts,
	base_revision, input_tokens, output_tokens, created_at, decided_at, base_files, revalidated_from`

func scanSuggestion(row pgx.Row) (Suggestion, error) {
	var s Suggestion
	var files, diags, attempts, bases []byte
	err := row.Scan(&s.ID, &s.SiteID, &s.userID, &s.Status, &s.Prompt, &s.Summary, &s.Provider, &s.Model, &s.IsLLM,
		&files, &diags, &attempts, &s.BaseRevision, &s.inputTokens, &s.outputTokens, &s.CreatedAt, &s.DecidedAt, &bases,
		&s.RevalidatedFrom)
	if err != nil {
		return s, err
	}
	s.CreatedAt = s.CreatedAt.UTC()
	if s.DecidedAt != nil {
		t := s.DecidedAt.UTC()
		s.DecidedAt = &t
	}
	if err := json.Unmarshal(files, &s.Files); err != nil {
		return s, err
	}
	if err := json.Unmarshal(diags, &s.Diagnostics); err != nil {
		return s, err
	}
	if err := json.Unmarshal(attempts, &s.Attempts); err != nil {
		return s, err
	}
	if err := json.Unmarshal(bases, &s.baseFiles); err != nil {
		return s, err
	}
	if s.Files == nil {
		s.Files = []SuggestionFile{}
	}
	if s.Diagnostics == nil {
		s.Diagnostics = []Diagnostic{}
	}
	if s.Attempts == nil {
		s.Attempts = []Attempt{}
	}
	return s, nil
}

func (m *Module) insert(ctx context.Context, q db.Querier, s Suggestion) error {
	files, _ := json.Marshal(s.Files)
	diags, _ := json.Marshal(s.Diagnostics)
	attempts, _ := json.Marshal(s.Attempts)
	bases := s.baseFiles
	if bases == nil {
		bases = []baseFile{}
	}
	baseJSON, _ := json.Marshal(bases)
	_, err := q.Exec(ctx, `INSERT INTO ai_suggestions (id, site_id, user_id, status, prompt, summary, provider, model, is_llm,
		files, diagnostics, attempts, base_revision, input_tokens, output_tokens, created_at, base_files, revalidated_from)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
		s.ID, s.SiteID, s.userID, s.Status, s.Prompt, s.Summary, s.Provider, s.Model, s.IsLLM, files, diags, attempts,
		s.BaseRevision, s.inputTokens, s.outputTokens, s.CreatedAt, baseJSON, s.RevalidatedFrom)
	return err
}

func (m *Module) get(ctx context.Context, q db.Querier, siteID, id string, lock bool) (Suggestion, error) {
	sql := `SELECT ` + suggestionCols + ` FROM ai_suggestions WHERE id = $1 AND site_id = $2`
	if lock {
		sql += ` FOR UPDATE`
	}
	return scanSuggestion(q.QueryRow(ctx, sql, id, siteID))
}

// usedToday counts the suggestions of the user since the start of the UTC day (the quota ledger).
func (m *Module) usedToday(ctx context.Context, userID string, now time.Time) (int, time.Time, error) {
	day := now.UTC().Truncate(24 * time.Hour)
	var n int
	// Re-validations (revalidated_from set) call no provider and are not counted (ADR-0870).
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM ai_suggestions WHERE user_id = $1 AND created_at >= $2
		AND revalidated_from IS NULL`, userID, day).Scan(&n)
	return n, day.Add(24 * time.Hour), err
}
