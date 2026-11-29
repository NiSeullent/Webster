package compile

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/kernel"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/storage"
	"webster/server/internal/realtime"
)

// BundleContentType is the media type of .wvb bundles.
const BundleContentType = "application/vnd.webster.wvb"

// PreviewTTL is the lifetime of preview builds (data-model.md §4.3).
const PreviewTTL = 7 * 24 * time.Hour

// Module implements Service, Reader and Purger and the Studio build routes.
type Module struct {
	d     *kernel.Deps
	log   *slog.Logger
	sb    *Sandbox
	sites Sites

	// SlotWait bounds how long a synchronous compile waits for a free worker before it is queued instead.
	SlotWait time.Duration

	mu       sync.Mutex
	inflight map[string]int // per-user concurrent compiles (rate class `compile`: 5 concurrent per user)
	manCache map[string]Manifest
}

var (
	_ Service = (*Module)(nil)
	_ Reader  = (*Module)(nil)
	_ Purger  = (*Module)(nil)
)

// New constructs the module and provides Service, Reader and Purger.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("compile"), SlotWait: 20 * time.Second, inflight: map[string]int{},
		manCache: map[string]Manifest{}}
	m.sb = NewSandbox(SandboxConfig{Node: d.Config.NodeBinary, CLI: LocateCLI(d.Config.WVCLI, d.Config.WVBinary),
		Workers: d.Config.CompileWorkers, Isolation: d.Config.CompileIsolation, Log: m.log})
	kernel.Provide[Service](d.Registry, "compile", m)
	kernel.Provide[Reader](d.Registry, "compile", m)
	kernel.Provide[Purger](d.Registry, "compile", m)
	kernel.Provide[realtime.BuildRenderer](d.Registry, "compile", m) // realtime.go: build.completed frames
	return m, nil
}

func (m *Module) Name() string { return "compile" }

// Wire looks up the sites module.
func (m *Module) Wire(d *kernel.Deps) (err error) {
	m.sites, err = kernel.MustLookup[Sites](d.Registry)
	if err != nil {
		return err
	}
	if d.Config.Production() {
		// Production refuses to start rather than compile untrusted sources in a sandbox that the isolation policy
		// rejects (ADR-0832); development and tests probe lazily on the first compile.
		if _, err := m.sb.Info(); err != nil {
			return err
		}
	}
	return nil
}

// Close removes the sandbox directory.
func (m *Module) Close() error {
	m.sb.Close()
	return nil
}

// Sandbox exposes the sandbox (tests, diagnostics).
func (m *Module) Sandbox() *Sandbox { return m.sb }

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("compileSite", m.compileSite)
	r.Handle("listBuilds", m.listBuilds)
	r.Handle("getBuild", m.getBuild)
	r.Handle("downloadPreviewBundle", m.downloadBundle, httpx.WithoutIdempotency())
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "compile-worker", Subjects: []string{"webster.compile.requested"},
		AckWait: 90 * time.Second, MaxDeliver: 3, Concurrency: max(1, m.sb.cfg.Workers), Handler: m.onRequested}}
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{
		{Name: "compile.preview_gc", Every: time.Hour, Run: m.previewGC},
		{Name: "compile.abandoned_builds", Every: 5 * time.Minute, Run: m.failAbandoned},
	}
}

// LocateCLI resolves the self-contained wv.mjs: WEBSTER_WV_CLI, a WEBSTER_WV_BIN that names a .mjs/.js file, or
// packages/cli/dist/wv.mjs found upwards from the working directory or the executable (development and tests).
func LocateCLI(cli, legacyBin string) string {
	if cli != "" {
		return cli
	}
	if strings.HasSuffix(legacyBin, ".mjs") || strings.HasSuffix(legacyBin, ".js") {
		return legacyBin
	}
	var starts []string
	if wd, err := os.Getwd(); err == nil {
		starts = append(starts, wd)
	}
	if exe, err := os.Executable(); err == nil {
		starts = append(starts, filepath.Dir(exe))
	}
	for _, s := range starts {
		for dir := s; ; dir = filepath.Dir(dir) {
			p := filepath.Join(dir, "packages", "cli", "dist", "wv.mjs")
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
			// The workspace root ends the search: a checkout without its own build must not silently use the build
			// of an enclosing checkout (a git worktree nested in another one), which compiles a different source tree.
			if st, err := os.Stat(filepath.Join(dir, "pnpm-workspace.yaml")); err == nil && !st.IsDir() {
				break
			}
			if filepath.Dir(dir) == dir {
				break
			}
		}
	}
	for _, p := range []string{"/opt/wv/wv.mjs", "/usr/local/lib/wv/wv.mjs"} {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

// ---------------------------------------------------------------------------------------------------------------
// Store (site_builds)
// ---------------------------------------------------------------------------------------------------------------

const buildCols = `id, site_id, kind, version_id, draft_revision, status, source_hash, asset_bindings_hash, compiler_name,
	compiler_version, wir_version, bundle_key, bundle_bytes, content_hash, bundle_sha256, page_count, forms, diagnostics,
	error_count, warning_count, stats, failure_reason, requested_by, created_at, started_at, finished_at, expires_at`

func scanBuild(row pgx.Row) (Build, error) {
	var b Build
	var diags, stats []byte
	err := row.Scan(&b.ID, &b.SiteID, &b.Kind, &b.VersionID, &b.DraftRevision, &b.Status, &b.SourceHash,
		&b.AssetBindingsHash, &b.CompilerName, &b.CompilerVersion, &b.WIRVersion, &b.BundleKey, &b.BundleBytes,
		&b.ContentHash, &b.BundleSHA256, &b.PageCount, &b.Forms, &diags, &b.ErrorCount, &b.WarningCount, &stats,
		&b.FailureReason, &b.RequestedBy, &b.CreatedAt, &b.StartedAt, &b.FinishedAt, &b.ExpiresAt)
	if err != nil {
		return b, err
	}
	b.Diagnostics = []Diagnostic{}
	_ = json.Unmarshal(diags, &b.Diagnostics)
	b.Stats = map[string]int64{}
	_ = json.Unmarshal(stats, &b.Stats)
	if b.Forms == nil {
		b.Forms = []string{}
	}
	b.CreatedAt = b.CreatedAt.UTC()
	return b, nil
}

// Get implements Reader (not_found when missing).
func (m *Module) Get(ctx context.Context, id string) (Build, error) {
	b, err := scanBuild(m.d.DB.Pool.QueryRow(ctx, `SELECT `+buildCols+` FROM site_builds WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return b, httpx.ErrNotFound()
	}
	return b, err
}

// CachedRelease implements Service.
func (m *Module) CachedRelease(ctx context.Context, siteID, sourceHash, assetBindingsHash string) (Build, bool, error) {
	info, err := m.sb.Info()
	if err != nil {
		return Build{}, false, nil
	}
	return m.cached(ctx, siteID, KindRelease, sourceHash, assetBindingsHash, info.Compiler.Version)
}

func (m *Module) cached(ctx context.Context, siteID, kind, sourceHash, abh, compilerVersion string) (Build, bool, error) {
	b, err := scanBuild(m.d.DB.Pool.QueryRow(ctx, `SELECT `+buildCols+` FROM site_builds
		WHERE site_id = $1 AND source_hash = $2 AND asset_bindings_hash = $3 AND compiler_version = $4 AND kind = $5
		  AND status = 'succeeded' AND (expires_at IS NULL OR expires_at > now() + interval '1 hour')
		ORDER BY created_at DESC LIMIT 1`, siteID, sourceHash, abh, compilerVersion, kind))
	if db.IsNoRows(err) {
		return Build{}, false, nil
	}
	return b, err == nil, err
}

// BundleURL implements Reader: a signed object-store URL.
func (m *Module) BundleURL(ctx context.Context, b Build, ttl time.Duration) (string, error) {
	if !b.Succeeded() || b.BundleKey == nil {
		return "", httpx.ErrUnprocessable("build_not_ready", "The build has no bundle.")
	}
	return m.d.Storage.SignedGetURL(ctx, *b.BundleKey, ttl, storage.SignOpts{ContentType: BundleContentType})
}

// OpenBundle implements Reader.
func (m *Module) OpenBundle(ctx context.Context, b Build) (io.ReadCloser, error) {
	if !b.Succeeded() || b.BundleKey == nil {
		return nil, httpx.ErrUnprocessable("build_not_ready", "The build has no bundle.")
	}
	return m.d.Storage.Get(ctx, *b.BundleKey)
}

// Manifest implements Reader (immutable per succeeded build, so cached in memory once read).
func (m *Module) Manifest(ctx context.Context, id string) (Manifest, error) {
	m.mu.Lock()
	if man, ok := m.manCache[id]; ok {
		m.mu.Unlock()
		return man, nil
	}
	m.mu.Unlock()
	var raw []byte
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT manifest FROM site_builds WHERE id = $1 AND status = 'succeeded'`, id).Scan(&raw)
	if db.IsNoRows(err) || (err == nil && raw == nil) {
		return Manifest{}, httpx.ErrNotFound()
	}
	if err != nil {
		return Manifest{}, err
	}
	var man Manifest
	if err := json.Unmarshal(raw, &man); err != nil {
		return Manifest{}, err
	}
	m.mu.Lock()
	if len(m.manCache) > 4096 {
		for k := range m.manCache { // bounded: drop an arbitrary half
			delete(m.manCache, k)
			if len(m.manCache) <= 2048 {
				break
			}
		}
	}
	m.manCache[id] = man
	m.mu.Unlock()
	return man, nil
}

// DeleteSiteBundles implements Purger.
func (m *Module) DeleteSiteBundles(ctx context.Context, siteID string) error {
	_, err := m.d.Storage.DeletePrefix(ctx, "bundles/"+siteID+"/")
	return err
}

// ---------------------------------------------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) sandboxUnavailable(err error) error {
	m.log.Error("compile sandbox unavailable", "err", err)
	return httpx.ErrUnavailable("The compiler is unavailable.").WithCause(err)
}

// Compile implements Service.
func (m *Module) Compile(ctx context.Context, req Request, wait bool) (Build, error) {
	if req.Kind != KindPreview && req.Kind != KindRelease {
		return Build{}, fmt.Errorf("compile: unknown kind %q", req.Kind)
	}
	info, err := m.sb.Info()
	if err != nil {
		return Build{}, m.sandboxUnavailable(err)
	}
	srcHash, _, err := SourceHash(req.Sources.Files)
	if err != nil {
		return Build{}, httpx.ErrInvalidField("/files", "unique", err.Error())
	}
	abh := AssetBindingsHash(req.Sources.Refs())
	if b, ok, err := m.cached(ctx, req.SiteID, req.Kind, srcHash, abh, info.Compiler.Version); err != nil || ok {
		return b, err
	}
	b := Build{ID: ids.New(ids.Build), SiteID: req.SiteID, Kind: req.Kind, Status: "queued", SourceHash: srcHash,
		AssetBindingsHash: abh, CompilerName: info.Compiler.Name, CompilerVersion: info.Compiler.Version}
	if req.Kind == KindRelease {
		b.VersionID = &req.VersionID
	} else {
		rev := req.DraftRevision
		b.DraftRevision = &rev
	}
	if req.RequestedBy != "" {
		b.RequestedBy = &req.RequestedBy
	}
	var release func()
	if wait {
		wctx, cancel := context.WithTimeout(ctx, m.SlotWait)
		release, err = m.sb.Acquire(wctx)
		cancel()
		if err != nil && ctx.Err() != nil {
			return Build{}, ctx.Err()
		}
	}
	if release == nil { // wait=false, or no worker slot in time: queue it
		err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
			if err := m.insert(ctx, tx, &b); err != nil {
				return err
			}
			data := map[string]any{"build_id": b.ID, "site_id": b.SiteID, "kind": b.Kind, "source_hash": b.SourceHash,
				"requested_by": req.RequestedBy, "deadline_ms": m.sb.cfg.WallTimeout.Milliseconds()}
			if b.VersionID != nil {
				data["version_id"] = *b.VersionID
			}
			if b.DraftRevision != nil {
				data["draft_revision"] = *b.DraftRevision
			}
			_, err := m.d.Bus.Enqueue(ctx, tx, "webster.compile.requested", bus.UserActor(req.RequestedBy), data)
			return err
		})
		if err != nil {
			return Build{}, err
		}
		return b, ErrQueued
	}
	defer release()
	now := time.Now().UTC()
	b.Status, b.StartedAt = "running", &now
	if err := m.insert(ctx, m.d.DB.Pool, &b); err != nil {
		return Build{}, err
	}
	return m.run(ctx, b, req.Sources)
}

func (m *Module) insert(ctx context.Context, q db.Querier, b *Build) error {
	row := q.QueryRow(ctx, `INSERT INTO site_builds (id, site_id, kind, version_id, draft_revision, status, source_hash,
		asset_bindings_hash, compiler_name, compiler_version, requested_by, started_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING `+buildCols,
		b.ID, b.SiteID, b.Kind, b.VersionID, b.DraftRevision, b.Status, b.SourceHash, b.AssetBindingsHash,
		b.CompilerName, b.CompilerVersion, b.RequestedBy, b.StartedAt)
	nb, err := scanBuild(row)
	if err != nil {
		return err
	}
	*b = nb
	return nil
}

func stdinFor(b Build, src SourceSet) StdinInput {
	in := StdinInput{Files: make(map[string]string, len(src.Files)), SiteID: b.SiteID, BuildID: b.ID}
	for _, f := range src.Files {
		in.Files[f.Path] = f.Content
	}
	if src.Assets != nil {
		in.Assets = src.Assets
	}
	return in
}

// run compiles b (status running, slot held) and records the outcome.
func (m *Module) run(ctx context.Context, b Build, src SourceSet) (Build, error) {
	res, err := m.sb.Compile(ctx, stdinFor(b, src))
	wctx := context.WithoutCancel(ctx)
	if err != nil {
		m.log.ErrorContext(ctx, "compile sandbox error", "build_id", b.ID, "err", err)
		res = &RunResult{FailureReason: "internal", Diagnostics: []Diagnostic{sandboxDiag("WV0001",
			"internal compiler error: the compile sandbox failed")}, Stats: map[string]int64{}}
	}
	var man *Manifest
	var key string
	if res.OK {
		key = "bundles/" + b.SiteID + "/" + b.ID + ".wvb"
		if err := m.d.Storage.Put(wctx, key, bytes.NewReader(res.Bundle), int64(len(res.Bundle)), BundleContentType); err != nil {
			m.log.ErrorContext(ctx, "compile: store bundle", "build_id", b.ID, "err", err)
			res.OK, res.FailureReason = false, "internal"
			res.Diagnostics = append(res.Diagnostics, sandboxDiag("WV0001", "internal compiler error: the bundle could not be stored"))
		} else {
			d := res.Decoded
			man = &Manifest{BuildID: b.ID, ContentHash: d.Manifest.ContentHash, SourceHash: d.Manifest.SourceHash,
				Pages: d.Pages, Assets: d.Manifest.Assets, Forms: d.Manifest.Forms, Components: d.Manifest.Components, Site: d.Site}
			if man.Assets == nil {
				man.Assets = []ManifestAsset{}
			}
		}
	}
	return m.finish(wctx, b, res, man, key)
}

func (m *Module) finish(ctx context.Context, b Build, res *RunResult, man *Manifest, key string) (Build, error) {
	errs, warns := 0, 0
	for _, d := range res.Diagnostics {
		switch d.Severity {
		case "error":
			errs++
		case "warning":
			warns++
		}
	}
	status := "failed"
	if res.OK {
		status = "succeeded"
		errs = 0
	} else if res.FailureReason == "cancelled" {
		status = "cancelled"
	}
	diags, _ := json.Marshal(res.Diagnostics)
	stats, _ := json.Marshal(res.Stats)
	var reason *string
	if !res.OK {
		r := res.FailureReason
		if r == "" {
			r = "internal"
		}
		reason = &r
	}
	var manJSON []byte
	var wirVer, contentHash, bundleSHA *string
	var bundleKey *string
	var bundleBytes, pageCount *int
	forms := []string{}
	if res.OK && man != nil {
		manJSON, _ = json.Marshal(man)
		v := res.Decoded.Manifest.WIR
		wirVer = &v
		ch := res.Decoded.Manifest.ContentHash
		contentHash = &ch
		bs := res.Decoded.BundleSHA256
		bundleSHA = &bs
		bundleKey = &key
		n := len(res.Bundle)
		bundleBytes = &n
		pc := len(man.Pages)
		pageCount = &pc
		forms = man.Forms
	}
	var expires *time.Time
	if b.Kind == KindPreview {
		t := time.Now().Add(PreviewTTL).UTC()
		expires = &t
	}
	ref, _, _ := m.sites.SiteRef(ctx, b.SiteID)
	var out Build
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		out, err = scanBuild(tx.QueryRow(ctx, `UPDATE site_builds SET status = $2, compiler_name = $3, compiler_version = $4,
			wir_version = $5, bundle_key = $6, bundle_bytes = $7, content_hash = $8, bundle_sha256 = $9, page_count = $10,
			forms = $11, diagnostics = $12, error_count = $13, warning_count = $14, stats = $15, failure_reason = $16,
			manifest = $17, finished_at = now(), expires_at = $18, started_at = coalesce(started_at, now())
			WHERE id = $1 RETURNING `+buildCols, b.ID, status, res.Compiler.Name, res.Compiler.Version, wirVer, bundleKey,
			bundleBytes, contentHash, bundleSHA, pageCount, forms, diags, errs, warns, stats, reason, manJSON, expires))
		if err != nil {
			return err
		}
		data := map[string]any{"build_id": out.ID, "site_id": out.SiteID, "owner_id": ref.OwnerID, "kind": out.Kind,
			"status": out.Status, "error_count": out.ErrorCount, "warning_count": out.WarningCount,
			"requested_by": out.RequestedBy}
		if out.ContentHash != nil {
			data["content_hash"] = *out.ContentHash
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.compile.completed", bus.SystemActor(), data)
		return err
	})
	if err != nil && key != "" {
		_ = m.d.Storage.Delete(ctx, key)
	}
	return out, err
}

// ---------------------------------------------------------------------------------------------------------------
// compile-worker consumer and jobs
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) onRequested(ctx context.Context, ev bus.Event) error {
	var in struct {
		BuildID string `json:"build_id"`
	}
	if err := ev.Decode(&in); err != nil || in.BuildID == "" {
		return bus.Permanent(fmt.Errorf("compile.requested: bad payload: %v", err))
	}
	if _, err := m.sb.Info(); err != nil {
		return bus.Retry(err, 30*time.Second)
	}
	release, err := m.sb.Acquire(ctx)
	if err != nil {
		return bus.Retry(err, 5*time.Second)
	}
	defer release()
	// Claim: queued, or running but abandoned by a crashed worker.
	b, err := scanBuild(m.d.DB.Pool.QueryRow(ctx, `UPDATE site_builds SET status = 'running', started_at = now()
		WHERE id = $1 AND (status = 'queued' OR (status = 'running' AND started_at < now() - interval '2 minutes'))
		RETURNING `+buildCols, in.BuildID))
	if db.IsNoRows(err) {
		return nil // already done (redelivery) or cancelled
	}
	if err != nil {
		return bus.Retry(err, 5*time.Second)
	}
	var src SourceSet
	if b.Kind == KindRelease && b.VersionID != nil {
		src, err = m.sites.VersionSources(ctx, b.SiteID, *b.VersionID)
	} else {
		var rev int64
		src, rev, err = m.sites.WorkingCopy(ctx, b.SiteID)
		if err == nil && (b.DraftRevision == nil || *b.DraftRevision != rev) {
			// The working copy moved on: compile what is there now and record it.
			srcHash, _, herr := SourceHash(src.Files)
			if herr == nil {
				_, err = m.d.DB.Pool.Exec(ctx, `UPDATE site_builds SET draft_revision = $2, source_hash = $3,
					asset_bindings_hash = $4 WHERE id = $1`, b.ID, rev, srcHash, AssetBindingsHash(src.Refs()))
			}
		}
	}
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			_, ferr := m.finish(ctx, b, &RunResult{FailureReason: "cancelled", Diagnostics: []Diagnostic{}, Stats: map[string]int64{}}, nil, "")
			return ferr
		}
		return bus.Retry(err, 10*time.Second)
	}
	done := make(chan struct{})
	go func() {
		t := time.NewTicker(10 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				bus.InProgress(ctx)
			}
		}
	}()
	_, err = m.run(ctx, b, src)
	close(done)
	if err != nil {
		return bus.Retry(err, 10*time.Second)
	}
	return nil
}

// previewGC deletes expired preview builds (row + object, data-model.md §7).
func (m *Module) previewGC(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, bundle_key FROM site_builds
		WHERE kind = 'preview' AND expires_at < now() ORDER BY expires_at LIMIT 500`)
	if err != nil {
		return err
	}
	type victim struct {
		id  string
		key *string
	}
	var vs []victim
	for rows.Next() {
		var v victim
		if err := rows.Scan(&v.id, &v.key); err != nil {
			rows.Close()
			return err
		}
		vs = append(vs, v)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, v := range vs {
		if v.key != nil {
			if err := m.d.Storage.Delete(ctx, *v.key); err != nil && !errors.Is(err, storage.ErrNotFound) {
				return err
			}
		}
		if _, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM site_builds WHERE id = $1`, v.id); err != nil {
			m.log.WarnContext(ctx, "preview gc: delete build", "build_id", v.id, "err", err)
		}
		m.mu.Lock()
		delete(m.manCache, v.id)
		m.mu.Unlock()
	}
	return nil
}

// failAbandoned fails builds stuck in queued/running (consumer DLQ, crashed instance).
func (m *Module) failAbandoned(ctx context.Context) error {
	_, err := m.d.DB.Pool.Exec(ctx, `UPDATE site_builds SET status = 'failed', failure_reason = 'internal', finished_at = now(),
		diagnostics = jsonb_build_array(jsonb_build_object('code', 'WV0001', 'severity', 'error', 'file', '',
		  'message', 'internal compiler error: the build was abandoned',
		  'range', '{"start":{"line":1,"col":1,"offset":0},"end":{"line":1,"col":1,"offset":0}}'::jsonb)),
		error_count = 1
		WHERE status IN ('queued', 'running') AND created_at < now() - interval '15 minutes'`)
	return err
}
