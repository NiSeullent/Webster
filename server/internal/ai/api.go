// Package ai owns Studio AI Mode (ADR-0653): `createAiSuggestion` asks a Provider for a change to a site project,
// validates every result on the server (output shape → parse → type check → security → viewport → sandboxed
// compile) with a repair loop that feeds diagnostics back, and stores the proposal for the user to review. The
// module never writes project files, never saves versions and never publishes: the client applies a reviewed patch
// through its editor and the normal file API, and the user publishes explicitly.
package ai

import (
	"context"
	"time"
)

// IDPrefix is the server-only id prefix of suggestions.
const IDPrefix = "aig_"

// Provider generates project changes. Implementations: LocalProvider (deterministic, default) and
// AnthropicProvider (Claude Messages API). Providers return full new file contents.
type Provider interface {
	Name() string
	// Model is the model id ("" for non-LLM providers).
	Model() string
	IsLLM() bool
	// Label is the human-readable description clients show (it must say when the provider is not an LLM).
	Label() string
	Generate(ctx context.Context, req GenerateRequest) (GenerateResult, error)
}

// GenerateRequest is one generation (or repair) round.
type GenerateRequest struct {
	Prompt    string
	Files     map[string]string // the current project (before any change of this suggestion)
	FocusPage string
	Attempt   int // 1-based
	// Previous is the failed result of the previous round (repair rounds only).
	Previous *Repair
}

// Repair describes why the previous round was rejected.
type Repair struct {
	Output      GenerateResult
	RawOutput   string
	Stage       string
	Diagnostics []Diagnostic
	// Conversation is provider-specific state carried between rounds (e.g. the Claude message history).
	Conversation any
}

// GenerateResult is a provider answer.
type GenerateResult struct {
	Summary string
	// Files are the changed files; a nil value deletes the file.
	Files        map[string]*string
	InputTokens  int
	OutputTokens int
	// Raw is the provider's raw text (fed back in repair rounds).
	Raw          string
	Conversation any
}

// Diagnostic mirrors the compiler diagnostic (OpenAPI Diagnostic).
type Diagnostic = diagnostic

// Suggestion is a stored proposal (OpenAPI AiSuggestion).
type Suggestion struct {
	ID           string           `json:"id"`
	SiteID       string           `json:"site_id"`
	Status       string           `json:"status"`
	Prompt       string           `json:"prompt"`
	Summary      string           `json:"summary"`
	Provider     string           `json:"provider"`
	Model        *string          `json:"model"`
	IsLLM        bool             `json:"is_llm"`
	Files        []SuggestionFile `json:"files"`
	Diagnostics  []Diagnostic     `json:"diagnostics"`
	Attempts     []Attempt        `json:"attempts"`
	BaseRevision *int64           `json:"base_revision"`
	// RevalidatedFrom is the stale suggestion this one re-validated (ADR-0870); nil for provider results.
	RevalidatedFrom *string    `json:"revalidated_from"`
	CreatedAt       time.Time  `json:"created_at"`
	DecidedAt       *time.Time `json:"decided_at"`

	userID       string
	inputTokens  int
	outputTokens int
	// baseFiles keeps the base content of every changed path (revalidation merges from it; never served).
	baseFiles []baseFile
}

// baseFile is one changed path in the working copy a suggestion was computed against (column base_files).
type baseFile struct {
	Path    string  `json:"path"`
	Hash    *string `json:"hash"`
	Content *string `json:"content"`
}

// SuggestionFile is one changed file of a proposal.
type SuggestionFile struct {
	Path    string  `json:"path"`
	Content *string `json:"content"`
	Change  string  `json:"change"` // added | modified | deleted
	// BaseHash is the SHA-256 of this path in the base working copy (nil: it did not exist, or a legacy row).
	BaseHash *string `json:"base_hash"`
}

// Attempt records one validation round.
type Attempt struct {
	Number     int      `json:"number"`
	OK         bool     `json:"ok"`
	Stage      string   `json:"stage"`
	ErrorCount int      `json:"error_count"`
	Codes      []string `json:"codes"`
}
