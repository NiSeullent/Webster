package ai

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/compile"
	"webster/server/internal/kernel"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/sites"
)

// Module implements the AI Mode routes (getAiStatus, createAiSuggestion, listAiSuggestions, getAiSuggestion,
// decideAiSuggestion).
type Module struct {
	d           *kernel.Deps
	log         *slog.Logger
	provider    Provider
	checker     Checker
	sb          *compile.Sandbox
	sites       sites.Reader
	work        compile.Sites
	maxAttempts int
	dailyQuota  int
	timeout     time.Duration
}

// New constructs the module. The provider comes from WEBSTER_AI_PROVIDER (`local` default, `anthropic`).
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("ai"), maxAttempts: max(1, d.Config.AIMaxAttempts), dailyQuota: max(0, d.Config.AIDailyQuota),
		timeout: d.Config.AITimeout}
	if m.timeout <= 0 {
		m.timeout = 120 * time.Second
	}
	switch d.Config.AIProvider {
	case "", "local":
		m.provider = LocalProvider{}
	case "anthropic", "claude":
		p, err := NewAnthropicProvider(AnthropicOptions{APIKey: d.Config.AIAPIKey, Model: d.Config.AIModel, BaseURL: d.Config.AIBaseURL, Timeout: m.timeout})
		if err != nil {
			return nil, err
		}
		m.provider = p
	default:
		return nil, fmt.Errorf("ai: unknown WEBSTER_AI_PROVIDER %q (local | anthropic)", d.Config.AIProvider)
	}
	// Its own sandbox (same CLI, limits and isolation as compile, ADR-0651) so validation never creates builds.
	m.sb = compile.NewSandbox(compile.SandboxConfig{Node: d.Config.NodeBinary, CLI: compile.LocateCLI(d.Config.WVCLI, d.Config.WVBinary),
		Workers: 2, Isolation: d.Config.CompileIsolation, Log: m.log})
	m.checker = SandboxChecker{SB: m.sb}
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "ai", F: m.export})
	return m, nil
}

func (m *Module) Name() string { return "ai" }

// Wire looks up the sites module (ownership checks and the stored working copy).
func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.sites, err = kernel.MustLookup[sites.Reader](d.Registry); err != nil {
		return err
	}
	m.work, err = kernel.MustLookup[compile.Sites](d.Registry)
	return err
}

// Close removes the sandbox directory.
func (m *Module) Close() error {
	m.sb.Close()
	return nil
}

// SetProvider replaces the provider (tests).
func (m *Module) SetProvider(p Provider) { m.provider = p }

// SetChecker replaces the validator (tests).
func (m *Module) SetChecker(c Checker) { m.checker = c }

// Provider returns the active provider.
func (m *Module) Provider() Provider { return m.provider }

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("getAiStatus", m.getStatus)
	r.Handle("createAiSuggestion", m.create, httpx.WithBodyLimit(8<<20))
	r.Handle("listAiSuggestions", m.list)
	r.Handle("getAiSuggestion", m.getOne)
	r.Handle("decideAiSuggestion", m.decide)
	r.Handle("revalidateAiSuggestion", m.revalidate, httpx.WithBodyLimit(8<<20))
}

// ---------------------------------------------------------------------------------------------------------------

func (m *Module) now() time.Time { return m.d.Clock.Now().UTC() }

func (m *Module) ownSite(ctx context.Context, v types.Viewer, siteID string) (sites.Site, error) {
	s, err := m.sites.Get(ctx, siteID)
	if err != nil {
		return s, err
	}
	d, err := m.d.Policy.CanEditSite(ctx, v, s.Ref())
	if err != nil {
		return s, err
	}
	return s, d.Err()
}

type quota struct {
	DailyLimit int       `json:"daily_limit"`
	UsedToday  int       `json:"used_today"`
	Remaining  int       `json:"remaining"`
	ResetsAt   time.Time `json:"resets_at"`
}

func (m *Module) quota(ctx context.Context, userID string) (quota, error) {
	used, resets, err := m.usedToday(ctx, userID, m.now())
	if err != nil {
		return quota{}, err
	}
	return quota{DailyLimit: m.dailyQuota, UsedToday: used, Remaining: max(0, m.dailyQuota-used), ResetsAt: resets}, nil
}

func (m *Module) getStatus(w http.ResponseWriter, r *http.Request) {
	v := httpx.ViewerFrom(r)
	q, err := m.quota(r.Context(), v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var model *string
	if s := m.provider.Model(); s != "" {
		model = &s
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"provider": m.provider.Name(), "model": model, "is_llm": m.provider.IsLLM(),
		"label": m.provider.Label(), "max_attempts": m.maxAttempts, "quota": q})
}

type fileIn struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

type createIn struct {
	Prompt       string   `json:"prompt"`
	Files        []fileIn `json:"files"`
	FocusPage    string   `json:"focus_page"`
	BaseRevision *int64   `json:"base_revision"`
}

// projectFiles is the working copy a request is about: the client's files (unsaved edits included) or, when the
// request has none, the stored working copy.
func projectFiles(in []fileIn, work compile.SourceSet) (map[string]string, error) {
	out := map[string]string{}
	if in == nil {
		for _, f := range work.Files {
			out[f.Path] = f.Content
		}
		return out, nil
	}
	total := 0
	for i, f := range in {
		if !sites.ValidFilePath(f.Path) {
			return nil, httpx.ErrInvalidField(fmt.Sprintf("/files/%d/path", i), "pattern", "Invalid project file path.")
		}
		if _, dup := out[f.Path]; dup {
			return nil, httpx.ErrInvalidField(fmt.Sprintf("/files/%d/path", i), "unique", "Duplicate file path.")
		}
		out[f.Path] = f.Content
		total += len(f.Content)
	}
	if total > maxProjectBytes {
		return nil, httpx.NewError(http.StatusRequestEntityTooLarge, "payload_too_large", "A project is limited to 5 MiB of sources.")
	}
	return out, nil
}

// stampBase records, for every changed path, its hash and content in the working copy the change was computed
// against (ADR-0870): clients compare the hashes before Apply; revalidation merges from the content.
func stampBase(s *Suggestion, base map[string]string) {
	s.baseFiles = make([]baseFile, 0, len(s.Files))
	for i := range s.Files {
		f := &s.Files[i]
		bf := baseFile{Path: f.Path}
		f.BaseHash = nil
		if c, ok := base[f.Path]; ok {
			h, cc := hashContent(c), c
			f.BaseHash, bf.Hash, bf.Content = &h, &h, &cc
		}
		s.baseFiles = append(s.baseFiles, bf)
	}
}

func decodeLarge(r *http.Request, v any) error {
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || (mt != "application/json" && !strings.HasSuffix(mt, "+json")) {
		return httpx.ErrInvalidJSON("Content-Type must be application/json.")
	}
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return httpx.ErrPayloadTooLarge("")
	}
	return httpx.DecodeBytes(data, v)
}

func (m *Module) create(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	site, err := m.ownSite(ctx, v, httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var in createIn
	if err := decodeLarge(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	in.Prompt = strings.TrimSpace(in.Prompt)
	if in.Prompt == "" {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/prompt", "minLength", "Describe the change you want."))
		return
	}
	q, err := m.quota(ctx, v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if q.Remaining <= 0 {
		e := httpx.NewError(http.StatusUnprocessableEntity, "quota_exceeded", fmt.Sprintf("You used all %d AI requests for today.", q.DailyLimit))
		e.Details = map[string]any{"daily_limit": q.DailyLimit, "resets_at": q.ResetsAt.Format(time.RFC3339)}
		httpx.WriteError(w, r, e)
		return
	}
	work, _, err := m.work.WorkingCopy(ctx, site.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	base, err := projectFiles(in.Files, work)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}

	gctx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	s, err := m.run(gctx, in.Prompt, in.FocusPage, base, work.Assets)
	if err != nil {
		var pe providerError
		if errors.As(err, &pe) {
			m.log.Warn("ai provider failed", "provider", m.provider.Name(), "err", pe.err)
			httpx.WriteError(w, r, httpx.ErrUnavailable("The AI provider is unavailable. Try again later."))
			return
		}
		httpx.WriteError(w, r, err)
		return
	}
	s.ID = ids.New(IDPrefix)
	s.SiteID = site.ID
	s.userID = v.UserID
	s.Prompt = in.Prompt
	s.BaseRevision = in.BaseRevision
	stampBase(&s, base)
	s.CreatedAt = m.now()
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if err := m.insert(ctx, tx, s); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "ai.suggest", TargetType: "site", TargetID: site.ID,
			Metadata: map[string]any{"suggestion_id": s.ID, "provider": s.Provider, "status": s.Status, "attempts": len(s.Attempts),
				"files": len(s.Files)}})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, s)
}

// providerError wraps a provider outage (→ 503, not stored, no quota used).
type providerError struct{ err error }

func (e providerError) Error() string { return e.err.Error() }

// run is the generate → validate → repair loop. It never touches the project.
func (m *Module) run(ctx context.Context, prompt, focus string, base map[string]string, assets map[string]compile.AssetBinding) (Suggestion, error) {
	s := Suggestion{Status: "rejected", Provider: m.provider.Name(), IsLLM: m.provider.IsLLM(), Files: []SuggestionFile{},
		Diagnostics: []Diagnostic{}, Attempts: []Attempt{}}
	if model := m.provider.Model(); model != "" {
		s.Model = &model
	}
	// Baseline diagnostics of the unchanged project (pre-existing warnings are tolerated).
	var baseline []Diagnostic
	if len(base) > 0 {
		if cr, err := m.checker.Check(ctx, base, assets); err == nil {
			baseline = cr.Diagnostics
		} else if ctx.Err() != nil {
			return s, ctx.Err()
		}
	}
	var prev *Repair
	for n := 1; n <= m.maxAttempts; n++ {
		res, err := m.provider.Generate(ctx, GenerateRequest{Prompt: prompt, Files: base, FocusPage: focus, Attempt: n, Previous: prev})
		s.inputTokens += res.InputTokens
		s.outputTokens += res.OutputTokens
		var nu ErrNotUnderstood
		var mal errMalformed
		switch {
		case err == nil:
		case errors.As(err, &nu):
			s.Attempts = append(s.Attempts, Attempt{Number: n, OK: false, Stage: StageOutput, Codes: []string{}})
			s.Summary = clip(nu.Hint, 500)
			return s, nil
		case errors.Is(err, ErrRefused):
			s.Attempts = append(s.Attempts, Attempt{Number: n, OK: false, Stage: StageProvider, Codes: []string{}})
			s.Summary = "The model declined this request."
			return s, nil
		case errors.As(err, &mal):
			s.Attempts = append(s.Attempts, Attempt{Number: n, OK: false, Stage: StageOutput, ErrorCount: 1, Codes: []string{}})
			s.Diagnostics = []Diagnostic{synth("WV0001", "", "malformed answer: "+mal.Error())}
			prev = &Repair{Output: res, RawOutput: res.Raw, Stage: StageOutput, Diagnostics: s.Diagnostics, Conversation: res.Conversation}
			continue
		default:
			if ctx.Err() != nil && len(s.Attempts) > 0 {
				s.Summary = "The AI request timed out."
				return s, nil
			}
			if len(s.Attempts) == 0 {
				return s, providerError{err}
			}
			s.Attempts = append(s.Attempts, Attempt{Number: n, OK: false, Stage: StageProvider, Codes: []string{}})
			s.Summary = "The AI provider failed during a repair round."
			return s, nil
		}
		val, err := Validate(ctx, m.checker, base, baseline, res, assets)
		if err != nil {
			return s, err
		}
		errs := 0
		for _, d := range val.Diagnostics {
			if d.Severity == "error" || !val.OK {
				errs++
			}
		}
		att := Attempt{Number: n, OK: val.OK, Stage: val.Stage, ErrorCount: errs, Codes: codesOf(val.Diagnostics)}
		if val.OK {
			att.ErrorCount = 0
		}
		s.Attempts = append(s.Attempts, att)
		s.Diagnostics = val.Diagnostics
		if val.OK {
			s.Status = "ready"
			s.Files = val.Files
			sort.Slice(s.Files, func(i, j int) bool { return s.Files[i].Path < s.Files[j].Path })
			s.Summary = clip(res.Summary, 500)
			return s, nil
		}
		s.Summary = clip(fmt.Sprintf("No valid change after %d attempt(s): the result failed the %s check.", n, val.Stage), 500)
		prev = &Repair{Output: res, RawOutput: res.Raw, Stage: val.Stage, Diagnostics: val.Diagnostics, Conversation: res.Conversation}
	}
	return s, nil
}

func (m *Module) list(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	site, err := m.ownSite(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	type cur struct {
		T  time.Time `json:"t"`
		ID string    `json:"id"`
	}
	c := cur{T: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), ID: "~"}
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listAiSuggestions", p.Cursor, &c); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+suggestionCols+` FROM ai_suggestions WHERE site_id = $1
		AND (created_at, id) < ($2, $3) ORDER BY created_at DESC, id DESC LIMIT $4`, site.ID, c.T, c.ID, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []Suggestion{}
	for rows.Next() {
		s, err := scanSuggestion(rows)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		items = append(items, s)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(items) > p.Limit {
		items = items[:p.Limit]
		last := items[len(items)-1]
		next = httpx.EncodeCursor("listAiSuggestions", cur{T: last.CreatedAt, ID: last.ID})
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) getOne(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	site, err := m.ownSite(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	s, err := m.get(ctx, m.d.DB.Pool, site.ID, httpx.PathParam(r, "suggestionId"), false)
	if db.IsNoRows(err) {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, s)
}

func (m *Module) decide(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	site, err := m.ownSite(ctx, v, httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var in struct {
		Decision     string `json:"decision"`
		CurrentFiles []struct {
			Path string  `json:"path"`
			Hash *string `json:"hash"`
		} `json:"current_files"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// The working copy the user applies onto: the client's hashes, or the stored working copy.
	var current map[string]string
	if in.Decision == "applied" {
		current = map[string]string{}
		if in.CurrentFiles != nil {
			for _, f := range in.CurrentFiles {
				if f.Hash != nil {
					current[f.Path] = *f.Hash
				}
			}
		} else {
			work, _, err := m.work.WorkingCopy(ctx, site.ID)
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			for _, f := range work.Files {
				current[f.Path] = hashContent(f.Content)
			}
		}
	}
	var out Suggestion
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.get(ctx, tx, site.ID, httpx.PathParam(r, "suggestionId"), true)
		if db.IsNoRows(err) {
			return httpx.ErrNotFound()
		}
		if err != nil {
			return err
		}
		if s.Status != "ready" {
			return httpx.ErrConflict("This suggestion was already " + s.Status + ".")
		}
		if current != nil {
			if stale := staleFiles(s, current); len(stale) > 0 {
				e := httpx.NewError(http.StatusConflict, "stale", "The project changed since this suggestion was made. Re-validate it on the current version or regenerate it.")
				e.Details = map[string]any{"paths": stale}
				return e
			}
		}
		now := m.now()
		if _, err := tx.Exec(ctx, `UPDATE ai_suggestions SET status = $2, decided_at = $3 WHERE id = $1`, s.ID, in.Decision, now); err != nil {
			return err
		}
		s.Status, s.DecidedAt = in.Decision, &now
		out = s
		action := "ai.apply"
		if in.Decision == "discarded" {
			action = "ai.discard"
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: action, TargetType: "site", TargetID: site.ID,
			Metadata: map[string]any{"suggestion_id": s.ID, "provider": s.Provider}})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// staleFiles lists the changed paths whose current hash differs from the suggestion's base hash (absent ⇔ nil).
// Rows stored before base hashes existed (a modified/deleted file without base_hash) cannot be checked.
func staleFiles(s Suggestion, current map[string]string) []string {
	var out []string
	for _, f := range s.Files {
		if f.BaseHash == nil && f.Change != "added" {
			continue
		}
		got, ok := current[f.Path]
		if (f.BaseHash == nil && ok) || (f.BaseHash != nil && (!ok || got != *f.BaseHash)) {
			out = append(out, f.Path)
		}
	}
	return out
}

// revalidate merges a stale suggestion's change (base → result) onto the current working copy and validates the
// merged project again (no provider call, no quota). The stale suggestion is discarded; the result is a new one.
func (m *Module) revalidate(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	site, err := m.ownSite(ctx, v, httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var in struct {
		Files []fileIn `json:"files"`
	}
	if err := decodeLarge(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	work, _, err := m.work.WorkingCopy(ctx, site.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	current, err := projectFiles(in.Files, work)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	old, err := m.get(ctx, m.d.DB.Pool, site.ID, httpx.PathParam(r, "suggestionId"), false)
	if db.IsNoRows(err) {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if old.Status != "ready" {
		httpx.WriteError(w, r, httpx.ErrConflict("This suggestion was already "+old.Status+"."))
		return
	}
	if len(old.baseFiles) == 0 && len(old.Files) > 0 {
		httpx.WriteError(w, r, httpx.ErrConflict("This suggestion was made before re-validation existed. Regenerate it."))
		return
	}
	res, conflicts := rebase(old, current)
	if len(conflicts) > 0 {
		e := httpx.ErrConflict("Your edits overlap the AI's change. Regenerate the suggestion on the current version.")
		e.Details = map[string]any{"paths": conflicts}
		httpx.WriteError(w, r, e)
		return
	}
	gctx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	var baseline []Diagnostic
	if cr, err := m.checker.Check(gctx, current, work.Assets); err == nil {
		baseline = cr.Diagnostics
	} else if gctx.Err() != nil {
		httpx.WriteError(w, r, gctx.Err())
		return
	}
	val, err := Validate(gctx, m.checker, current, baseline, res, work.Assets)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	n := Suggestion{ID: ids.New(IDPrefix), SiteID: site.ID, userID: v.UserID, Status: "rejected", Prompt: old.Prompt,
		Provider: old.Provider, Model: old.Model, IsLLM: old.IsLLM, Files: []SuggestionFile{}, Diagnostics: val.Diagnostics,
		RevalidatedFrom: &old.ID, CreatedAt: m.now()}
	att := Attempt{Number: 1, OK: val.OK, Stage: val.Stage, Codes: codesOf(val.Diagnostics)}
	if val.OK {
		n.Status, n.Files, n.Summary = "ready", val.Files, old.Summary
		sort.Slice(n.Files, func(i, j int) bool { return n.Files[i].Path < n.Files[j].Path })
	} else {
		att.ErrorCount = len(val.Diagnostics)
		n.Summary = clip(fmt.Sprintf("On the current version the change fails the %s check.", val.Stage), 500)
	}
	n.Attempts = []Attempt{att}
	if n.Diagnostics == nil {
		n.Diagnostics = []Diagnostic{}
	}
	stampBase(&n, current)
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		cur, err := m.get(ctx, tx, site.ID, old.ID, true)
		if err != nil {
			return err
		}
		if cur.Status != "ready" {
			return httpx.ErrConflict("This suggestion was already " + cur.Status + ".")
		}
		if _, err := tx.Exec(ctx, `UPDATE ai_suggestions SET status = 'discarded', decided_at = $2 WHERE id = $1`, old.ID, n.CreatedAt); err != nil {
			return err
		}
		if err := m.insert(ctx, tx, n); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "ai.revalidate", TargetType: "site", TargetID: site.ID,
			Metadata: map[string]any{"suggestion_id": n.ID, "from": old.ID, "status": n.Status, "files": len(n.Files)}})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, n)
}

// rebase turns a suggestion's change into a change of current: every changed path is three-way merged (the
// suggestion's base → its result, onto the current content). Paths where the user's edits overlap are conflicts.
func rebase(s Suggestion, current map[string]string) (GenerateResult, []string) {
	bases := map[string]baseFile{}
	for _, b := range s.baseFiles {
		bases[b.Path] = b
	}
	res := GenerateResult{Summary: s.Summary, Files: map[string]*string{}}
	var conflicts []string
	for _, f := range s.Files {
		b := bases[f.Path]
		cur, exists := current[f.Path]
		switch {
		case f.Content == nil: // the AI deletes the file
			if !exists {
				continue
			}
			if b.Content == nil || cur != *b.Content {
				conflicts = append(conflicts, f.Path)
				continue
			}
			res.Files[f.Path] = nil
		case b.Content == nil: // the AI adds the file
			if exists && cur != *f.Content {
				conflicts = append(conflicts, f.Path)
				continue
			}
			c := *f.Content
			res.Files[f.Path] = &c
		default:
			if !exists {
				conflicts = append(conflicts, f.Path)
				continue
			}
			merged, ok := merge3(*b.Content, cur, *f.Content)
			if !ok {
				conflicts = append(conflicts, f.Path)
				continue
			}
			res.Files[f.Path] = &merged
		}
	}
	return res, conflicts
}

// export writes the user's AI Mode history into the data export (prompts are personal data).
func (m *Module) export(ctx context.Context, userID string, w pdata.ExportWriter) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+suggestionCols+` FROM ai_suggestions WHERE user_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	var all []Suggestion
	for rows.Next() {
		s, err := scanSuggestion(rows)
		if err != nil {
			return err
		}
		all = append(all, s)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(all) == 0 {
		return nil
	}
	return w.WriteJSON("suggestions.json", all)
}
