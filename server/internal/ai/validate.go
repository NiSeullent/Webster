package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"webster/server/internal/compile"
	"webster/server/internal/sites"
)

type diagnostic = compile.Diagnostic

// Checker compiles a candidate project in the sandbox (the server never trusts a client or provider result).
type Checker interface {
	Check(ctx context.Context, files map[string]string, assets map[string]compile.AssetBinding) (CheckResult, error)
}

// CheckResult is the sandboxed compile outcome.
type CheckResult struct {
	OK            bool
	FailureReason string
	Diagnostics   []Diagnostic
}

// SandboxChecker runs `wv compile --stdin-json` through the compile sandbox (ADR-0651).
type SandboxChecker struct{ SB *compile.Sandbox }

func (c SandboxChecker) Check(ctx context.Context, files map[string]string, assets map[string]compile.AssetBinding) (CheckResult, error) {
	release, err := c.SB.Acquire(ctx)
	if err != nil {
		return CheckResult{}, err
	}
	defer release()
	r, err := c.SB.Compile(ctx, compile.StdinInput{Files: files, Assets: assets})
	if err != nil {
		return CheckResult{}, err
	}
	return CheckResult{OK: r.OK, FailureReason: r.FailureReason, Diagnostics: r.Diagnostics}, nil
}

// Stages, in validation order (OpenAPI AiAttempt.stage).
const (
	StageProvider = "provider"
	StageOutput   = "output"
	StageParse    = "parse"
	StageTypes    = "types"
	StageSecurity = "security"
	StageViewport = "viewport"
	StageCompile  = "compile"
	StageOK       = "ok"
)

var stageOrder = []string{StageParse, StageTypes, StageSecurity, StageViewport, StageCompile}

// stageOf classifies a diagnostic code (language.md §14 ranges).
func stageOf(code string) string {
	switch {
	case strings.HasPrefix(code, "WV1"), strings.HasPrefix(code, "WV2"):
		return StageParse
	case strings.HasPrefix(code, "WV43"):
		return StageSecurity
	case strings.HasPrefix(code, "WV42"):
		return StageViewport
	case strings.HasPrefix(code, "WV3"), strings.HasPrefix(code, "WV40"), strings.HasPrefix(code, "WV41"), strings.HasPrefix(code, "WV44"):
		return StageTypes
	default: // WV5xxx limits, WV6xxx versions, WV0001 internal, sandbox failures
		return StageCompile
	}
}

// warningKey identifies a warning for the "no new viewport/security warnings" rule.
func warningKey(d Diagnostic) string { return d.Code + "\x00" + d.File }

// Limits of a proposal (the project limits of the sites module, ADR-0652).
const (
	maxFileBytes    = 512 * 1024
	maxProjectFiles = 500
	maxProjectBytes = 5 * 1024 * 1024
)

// Server-side defence in depth on top of the compiler's WV43xx rules: dangerous URL schemes right at the start of
// a string literal, and Trojan-Source bidi controls anywhere.
var (
	reDangerousURL = regexp.MustCompile(`(?i)"\s*(javascript|vbscript|data|file|blob)\s*:`)
	reBidi         = regexp.MustCompile("[‪-‮⁦-⁩]")
)

// Validation is the outcome of validating one provider result.
type Validation struct {
	OK          bool
	Stage       string
	Diagnostics []Diagnostic // blocking diagnostics (failure) or remaining warnings/infos (success)
	Merged      map[string]string
	Files       []SuggestionFile
}

func synth(code, file, msg string) Diagnostic {
	return Diagnostic{Code: code, Severity: "error", Message: msg, File: file,
		Range: json.RawMessage(`{"start":{"line":1,"col":1,"offset":0},"end":{"line":1,"col":1,"offset":0}}`)}
}

// Validate merges res into base and runs: output shape → (sandboxed compile) → parse → types → security →
// viewport → compile. baseline holds the diagnostics of the unchanged project: viewport and security WARNINGS are
// tolerated only when they were already there.
func Validate(ctx context.Context, chk Checker, base map[string]string, baseline []Diagnostic, res GenerateResult, assets map[string]compile.AssetBinding) (Validation, error) {
	v := Validation{Stage: StageOutput}
	merged := make(map[string]string, len(base))
	for p, c := range base {
		merged[p] = c
	}
	paths := make([]string, 0, len(res.Files))
	for p := range res.Files {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	var out []Diagnostic
	for _, p := range paths {
		c := res.Files[p]
		if !sites.ValidFilePath(p) {
			out = append(out, synth("WV0001", "", fmt.Sprintf("invalid file path %q (allowed: project-relative .wview/.wcomp/.wdesign/.wtemplate paths)", p)))
			continue
		}
		if c == nil {
			if _, ok := base[p]; ok {
				delete(merged, p)
				v.Files = append(v.Files, SuggestionFile{Path: p, Content: nil, Change: "deleted"})
			}
			continue
		}
		switch {
		case len(*c) > maxFileBytes:
			out = append(out, synth("WV5001", p, "file larger than 512 KiB"))
			continue
		case !utf8.ValidString(*c) || strings.ContainsRune(*c, 0):
			out = append(out, synth("WV1011", p, "file is not valid UTF-8 text"))
			continue
		}
		old, existed := base[p]
		if existed && old == *c {
			continue
		}
		merged[p] = *c
		change := "modified"
		if !existed {
			change = "added"
		}
		cc := *c
		v.Files = append(v.Files, SuggestionFile{Path: p, Content: &cc, Change: change})
	}
	total := 0
	for p, c := range merged {
		total += len(c)
		if reDangerousURL.MatchString(c) {
			out = append(out, synth("WV4302", p, "blocked URL scheme (javascript:, data:, file:, blob:, vbscript:) — server check"))
		}
		if reBidi.MatchString(c) {
			out = append(out, synth("WV1013", p, "bidirectional control character — server check"))
		}
	}
	if len(merged) > maxProjectFiles || total > maxProjectBytes {
		out = append(out, synth("WV5002", "", "the project would exceed 500 files or 5 MiB of sources"))
	}
	if _, ok := merged[entryOf(merged)]; !ok {
		out = append(out, synth("WV3016", "", "the entry file main.wview is missing"))
	}
	if len(out) > 0 {
		// a security finding is reported as the security stage
		for _, d := range out {
			if d.Code == "WV4302" || d.Code == "WV1013" {
				return Validation{Stage: StageSecurity, Diagnostics: out}, nil
			}
		}
		return Validation{Stage: StageOutput, Diagnostics: out}, nil
	}
	if len(v.Files) == 0 {
		return Validation{Stage: StageOutput, Diagnostics: []Diagnostic{synth("WV0001", "", "the answer does not change the project")}}, nil
	}
	cr, err := chk.Check(ctx, merged, assets)
	if err != nil {
		return Validation{}, err
	}
	// Classify blocking diagnostics by stage.
	known := map[string]int{}
	for _, d := range baseline {
		if d.Severity == "warning" {
			known[warningKey(d)]++
		}
	}
	blocking := map[string][]Diagnostic{}
	var rest []Diagnostic
	for _, d := range cr.Diagnostics {
		st := stageOf(d.Code)
		switch {
		case d.Severity == "error":
			blocking[st] = append(blocking[st], d)
		case d.Severity == "warning" && (st == StageViewport || st == StageSecurity):
			if known[warningKey(d)] > 0 {
				known[warningKey(d)]--
				rest = append(rest, d)
			} else {
				blocking[st] = append(blocking[st], d)
			}
		default:
			rest = append(rest, d)
		}
	}
	if !cr.OK && len(blocking) == 0 {
		reason := cr.FailureReason
		if reason == "" {
			reason = "internal"
		}
		blocking[StageCompile] = append(blocking[StageCompile], synth("WV0001", "", "compile failed ("+reason+")"))
	}
	for _, st := range stageOrder {
		if ds := blocking[st]; len(ds) > 0 {
			return Validation{Stage: st, Diagnostics: ds}, nil
		}
	}
	v.OK, v.Stage, v.Diagnostics, v.Merged = true, StageOK, rest, merged
	if v.Diagnostics == nil {
		v.Diagnostics = []Diagnostic{}
	}
	return v, nil
}

func codesOf(ds []Diagnostic) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, d := range ds {
		if !seen[d.Code] && len(out) < 50 {
			seen[d.Code] = true
			out = append(out, d.Code)
		}
	}
	return out
}

func rangeStart(d Diagnostic) string {
	var r struct {
		Start struct{ Line, Col int } `json:"start"`
	}
	_ = json.Unmarshal(d.Range, &r)
	return fmt.Sprintf("%d:%d", r.Start.Line, r.Start.Col)
}
