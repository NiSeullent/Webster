// Package app assembles the monolith: platform services, the module registry (registry.go), the contract-driven
// router, consumers and the scheduler. cmd/webster and the test kit both build the server through New.
package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"webster/server/api"
	"webster/server/internal/adapters/payment"
	"webster/server/internal/adapters/push"
	"webster/server/internal/auth"
	"webster/server/internal/kernel"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/cache"
	"webster/server/internal/platform/clock"
	"webster/server/internal/platform/config"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/health"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/idempotency"
	"webster/server/internal/platform/ratelimit"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/search"
	"webster/server/internal/platform/storage"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/migrations"
)

// Options configure New.
type Options struct {
	Config *config.Config
	Log    *slog.Logger
	// Factories overrides the registry (tests); nil uses Factories.
	Factories []kernel.Factory
	Clock     clock.Clock
	// Migrate forces running migrations (otherwise Config.AutoMigrate decides).
	Migrate bool
}

// App is an assembled server.
type App struct {
	Deps      *kernel.Deps
	Modules   []kernel.Module
	Router    *httpx.Router
	Handler   http.Handler
	Scheduler *scheduler.Scheduler
	Consumers []bus.Consumer
	started   time.Time
	closeOnce sync.Once
}

// New connects every dependency and builds the modules. Postgres, NATS and the object store are required;
// Valkey and Meilisearch may be down at startup (the instance is then "degraded").
func New(ctx context.Context, opt Options) (*App, error) {
	cfg, log := opt.Config, opt.Log
	if log == nil {
		log = slog.Default()
	}
	if opt.Clock == nil {
		opt.Clock = clock.System{}
	}
	httpx.SetCursorKey(cfg.SecretKey)
	spec, err := httpx.LoadSpec(api.OpenAPI)
	if err != nil {
		return nil, err
	}
	d := &kernel.Deps{Config: cfg, Log: log, Clock: opt.Clock, Spec: spec, Registry: kernel.NewRegistry(), Hooks: kernel.NewHooks()}
	a := &App{Deps: d, started: time.Now()}

	if d.DB, err = db.Open(ctx, cfg.DatabaseURL, cfg.DBMaxConns); err != nil {
		return nil, err
	}
	if cfg.AutoMigrate || opt.Migrate {
		applied, err := db.Migrate(ctx, d.DB.Pool, migrations.FS)
		if err != nil {
			a.Close()
			return nil, err
		}
		if len(applied) > 0 {
			log.Info("migrations applied", "versions", applied)
		}
	}
	if d.Cache, err = cache.Open(ctx, cfg.ValkeyURL, cfg.Namespace); err != nil {
		log.Warn("valkey unavailable at startup (degraded)", "err", err)
	}
	if d.Bus, err = bus.Connect(ctx, cfg.NATSURL, cfg.Namespace, d.DB, log.With("component", "bus")); err != nil {
		a.Close()
		return nil, err
	}
	if err := d.Bus.EnsureStreams(ctx); err != nil {
		a.Close()
		return nil, err
	}
	d.Storage, err = storage.Open(ctx, storage.Config{Endpoint: cfg.S3Endpoint, PublicURL: cfg.S3PublicURL,
		AccessKey: cfg.S3AccessKey, SecretKey: cfg.S3SecretKey, Region: cfg.S3Region, UseSSL: cfg.S3UseSSL, Bucket: cfg.S3Bucket})
	if err != nil {
		if d.Storage == nil {
			a.Close()
			return nil, err
		}
		log.Warn("object storage not ready at startup", "err", err)
	}
	d.Search = search.New(cfg.MeiliURL, cfg.MeiliKey, cfg.Namespace, log.With("component", "search"))
	d.Limiter = ratelimit.New(d.Cache, cfg.RateLimitScale, log.With("component", "ratelimit"))
	d.Audit = audit.New(d.DB, d.Cache)
	d.Policy = policy.New(nil, nil, nil, nil, opt.Clock.Now)
	if d.Push, err = push.New(cfg.PushProvider, log.With("component", "push")); err != nil {
		a.Close()
		return nil, err
	}
	if d.Payment, err = payment.New(cfg.PaymentProvider, cfg.PaymentWebhookSecret, log.With("component", "payment")); err != nil {
		a.Close()
		return nil, err
	}

	// Modules: construct (Provide), defaults, policy sources, Wire.
	factories := opt.Factories
	if factories == nil {
		factories = Factories
	}
	names := map[string]bool{}
	for _, f := range factories {
		m, err := f(d)
		if err != nil {
			a.Close()
			return nil, fmt.Errorf("module: %w", err)
		}
		if names[m.Name()] {
			a.Close()
			return nil, fmt.Errorf("module %q registered twice", m.Name())
		}
		names[m.Name()] = true
		a.Modules = append(a.Modules, m)
	}
	if s, ok := kernel.Lookup[policy.RelationSource](d.Registry); ok {
		d.Policy.SetRelationSource(s)
	}
	if s, ok := kernel.Lookup[policy.UserStateSource](d.Registry); ok {
		d.Policy.SetUserStateSource(s)
	}
	if s, ok := kernel.Lookup[policy.PrivacySource](d.Registry); ok {
		d.Policy.SetPrivacySource(s)
	}
	if s, ok := kernel.Lookup[policy.FlagSource](d.Registry); ok {
		d.Policy.SetFlagSource(s)
	}
	if s, ok := kernel.Lookup[policy.MessageAssetSource](d.Registry); ok {
		d.Policy.SetMessageAssetSource(s)
	}
	if s, ok := kernel.Lookup[policy.StorySource](d.Registry); ok {
		d.Policy.SetStorySource(s)
	}
	for _, m := range a.Modules {
		if w, ok := m.(kernel.Wirer); ok {
			if err := w.Wire(d); err != nil {
				a.Close()
				return nil, fmt.Errorf("wire %s: %w", m.Name(), err)
			}
		}
	}

	// HTTP.
	a.Router = httpx.NewRouter(spec)
	a.Router.Use(d.Limiter.Middleware())
	a.Router.Use(idempotency.New(d.DB).Middleware())
	health.Register(a.Router.ForModule("platform"), a.probes())
	for _, m := range a.Modules {
		m.Routes(a.Router.ForModule(m.Name()))
	}
	a.Handler = a.buildHandler()

	// Workers.
	a.Scheduler = scheduler.New(d.DB, cfg.Namespace, log.With("component", "scheduler"))
	a.Scheduler.Add(platformJobs(d)...)
	for _, m := range a.Modules {
		if jp, ok := m.(kernel.JobProvider); ok {
			a.Scheduler.Add(jp.Jobs()...)
		}
		if cp, ok := m.(kernel.ConsumerProvider); ok {
			a.Consumers = append(a.Consumers, cp.Consumers()...)
		}
	}
	return a, nil
}

func (a *App) probes() *health.Probes {
	d := a.Deps
	return &health.Probes{Version: config.Version, Started: a.started,
		Postgres: d.DB.Ping,
		Valkey: func(ctx context.Context) error {
			if d.Cache == nil {
				return errors.New("not configured")
			}
			return d.Cache.Ping(ctx).Err()
		},
		NATS:    d.Bus.Healthy,
		Storage: d.Storage.Healthy,
		Search:  d.Search.Healthy,
	}
}

type anonAuth struct{}

func (anonAuth) Authenticate(context.Context, string) (types.Viewer, error) {
	return types.Viewer{}, httpx.ErrUnauthenticated()
}

func (a *App) buildHandler() http.Handler {
	d := a.Deps
	cfg := d.Config
	var authn httpx.Authenticator = anonAuth{}
	if x, ok := kernel.Lookup[auth.Authenticator](d.Registry); ok {
		authn = x
	}
	csrfDenied := func(ctx context.Context, v types.Viewer, reason string) {
		_, _ = d.Audit.RecordSampled(ctx, "csrf:"+v.UserID+":"+reason, time.Minute, audit.Entry{ActorID: v.UserID,
			Action: "policy.denied", Outcome: audit.Denied, Metadata: map[string]any{"reason": "csrf_" + reason}})
	}
	mux := chi.NewRouter()
	mux.Use(httpx.RequestMeta(cfg.TrustedProxies, d.Log))
	mux.Use(httpx.AccessLog(d.Log))
	mux.Use(httpx.Recover(d.Log))
	mux.Use(httpx.SecurityHeadersWith(cfg.HSTS))
	mux.Use(httpx.CORS(cfg.AllowedOrigins))
	mux.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(policy.WithRequestCache(r.Context())))
		})
	})
	mux.Use(httpx.Authenticate(authn, cfg.AllowedOrigins, csrfDenied))
	mux.Get("/v1/openapi.yaml", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=300")
		_, _ = w.Write(api.OpenAPI)
	})
	a.Router.Mount(mux)
	mux.NotFound(func(w http.ResponseWriter, r *http.Request) { httpx.WriteError(w, r, httpx.ErrNotFound()) })
	mux.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, r, httpx.NewError(http.StatusMethodNotAllowed, "not_supported", "Method not allowed."))
	})
	return mux
}

// RunWorkers runs the outbox relay and every consumer until ctx is done.
func (a *App) RunWorkers(ctx context.Context) error {
	errc := make(chan error, 2)
	go func() { errc <- a.Deps.Bus.RunRelay(ctx) }()
	go func() { errc <- a.Deps.Bus.RunConsumers(ctx, a.Consumers) }()
	var first error
	for i := 0; i < 2; i++ {
		if err := <-errc; err != nil && first == nil {
			first = err
		}
	}
	return first
}

// RunScheduler runs the leader-elected scheduler until ctx is done.
func (a *App) RunScheduler(ctx context.Context) error { return a.Scheduler.Run(ctx) }

// Close releases every connection.
func (a *App) Close() {
	a.closeOnce.Do(func() {
		for _, m := range a.Modules {
			if c, ok := m.(kernel.Closer); ok {
				_ = c.Close()
			}
		}
		if a.Deps.Bus != nil {
			a.Deps.Bus.Close()
		}
		if a.Deps.Cache != nil {
			_ = a.Deps.Cache.Close()
		}
		if a.Deps.DB != nil {
			a.Deps.DB.Close()
		}
	})
}

// RouteCoverage reports implemented and unimplemented operationIds (by module) for diagnostics.
func (a *App) RouteCoverage() (implemented map[string][]string, unimplemented []string) {
	implemented = map[string][]string{}
	for _, id := range a.Router.Implemented() {
		by := a.Router.RegisteredBy(id)
		implemented[by] = append(implemented[by], id)
	}
	for k := range implemented {
		sort.Strings(implemented[k])
	}
	return implemented, a.Router.Unimplemented()
}

func platformJobs(d *kernel.Deps) []scheduler.Job {
	exec := func(sql string) func(ctx context.Context) error {
		return func(ctx context.Context) error {
			_, err := d.DB.Pool.Exec(ctx, sql)
			return err
		}
	}
	return []scheduler.Job{
		{Name: "platform.outbox_cleanup", Every: time.Hour,
			Run: exec(`DELETE FROM event_outbox WHERE published_at < now() - interval '7 days'`)},
		{Name: "platform.processed_events_purge", Every: 24 * time.Hour,
			Run: exec(`DELETE FROM processed_events WHERE processed_at < now() - interval '14 days'`)},
		{Name: "platform.idempotency_purge", Every: time.Hour,
			Run: exec(`DELETE FROM idempotency_keys WHERE expires_at < now()`)},
		{Name: "platform.audit_purge", Every: 24 * time.Hour, Run: exec(`SELECT audit_logs_purge()`)},
	}
}
