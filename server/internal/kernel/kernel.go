// Package kernel defines what a module is and what it receives: the Module contract, the Deps bundle of platform
// services, a typed registry for cross-module interfaces and the hooks (user provisioning, personal-data export and
// erasure, seeding). See server/README.md "How to add a module" and ADR-0500.
package kernel

import (
	"context"
	"fmt"
	"log/slog"
	"reflect"
	"sort"
	"sync"

	"webster/server/internal/adapters/payment"
	"webster/server/internal/adapters/push"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/cache"
	"webster/server/internal/platform/clock"
	"webster/server/internal/platform/config"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/ratelimit"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/search"
	"webster/server/internal/platform/storage"
	"webster/server/internal/policy"
)

// Module is a feature package (server-modules.md M-1.1). Routes registers handlers by operationId on the
// contract-driven router.
type Module interface {
	Name() string
	Routes(r *httpx.Router)
}

// ConsumerProvider is implemented by modules with event consumers.
type ConsumerProvider interface {
	Consumers() []bus.Consumer
}

// JobProvider is implemented by modules with periodic jobs (run by the leader-elected scheduler).
type JobProvider interface {
	Jobs() []scheduler.Job
}

// Wirer is implemented by modules that look up other modules' interfaces. Wire runs after every module was
// constructed (and has called Provide), in registry order.
type Wirer interface {
	Wire(d *Deps) error
}

// Seeder is implemented by modules that contribute demo data to `webster seed`. Seeders run in registry order
// after the core users exist.
type Seeder interface {
	Seed(ctx context.Context, s *SeedContext) error
}

// Closer is implemented by modules holding resources.
type Closer interface {
	Close() error
}

// Factory constructs a module. Factories are listed in internal/app/registry.go.
type Factory func(d *Deps) (Module, error)

// Deps bundles the platform services handed to every module.
type Deps struct {
	Config  *config.Config
	Log     *slog.Logger
	Clock   clock.Clock
	DB      *db.DB
	Cache   *cache.Cache
	Bus     *bus.Bus
	Storage *storage.S3
	Search  *search.Meili
	Limiter *ratelimit.Limiter
	Audit   *audit.Service
	Policy  *policy.Engine
	Spec    *httpx.Spec
	Push    push.Sender
	Payment payment.Provider

	Registry *Registry
	Hooks    *Hooks
}

// Logger returns a logger tagged with the module name.
func (d *Deps) Logger(module string) *slog.Logger { return d.Log.With("module", module) }

// ---------------------------------------------------------------------------------------------------------------
// Registry: typed cross-module interfaces
// ---------------------------------------------------------------------------------------------------------------

// Registry maps an interface type to its single implementation.
type Registry struct {
	mu sync.RWMutex
	m  map[reflect.Type]entry
}

type entry struct {
	v  any
	by string
}

// NewRegistry returns an empty registry.
func NewRegistry() *Registry { return &Registry{m: map[reflect.Type]entry{}} }

// Provide registers impl as the implementation of interface T. Providing the same interface twice panics: two
// modules claiming one contract is a wiring bug.
func Provide[T any](r *Registry, module string, impl T) {
	t := reflect.TypeOf((*T)(nil)).Elem()
	r.mu.Lock()
	defer r.mu.Unlock()
	if prev, ok := r.m[t]; ok {
		panic(fmt.Sprintf("kernel: %s provided twice (by %q and %q)", t, prev.by, module))
	}
	r.m[t] = entry{v: impl, by: module}
}

// ProvideDefault registers impl only when no module provided T (transitional defaults, internal/bootstrap).
func ProvideDefault[T any](r *Registry, impl T) {
	t := reflect.TypeOf((*T)(nil)).Elem()
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.m[t]; !ok {
		r.m[t] = entry{v: impl, by: "bootstrap (default)"}
	}
}

// Lookup returns the implementation of T, if any.
func Lookup[T any](r *Registry) (T, bool) {
	t := reflect.TypeOf((*T)(nil)).Elem()
	r.mu.RLock()
	defer r.mu.RUnlock()
	e, ok := r.m[t]
	if !ok {
		var zero T
		return zero, false
	}
	return e.v.(T), true
}

// LookupOr returns the implementation of T or def.
func LookupOr[T any](r *Registry, def T) T {
	if v, ok := Lookup[T](r); ok {
		return v
	}
	return def
}

// MustLookup returns the implementation of T or an error naming the missing contract.
func MustLookup[T any](r *Registry) (T, error) {
	v, ok := Lookup[T](r)
	if !ok {
		return v, fmt.Errorf("kernel: no module provides %s", reflect.TypeOf((*T)(nil)).Elem())
	}
	return v, nil
}

// Provided lists "type ← module" pairs (diagnostics).
func (r *Registry) Provided() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []string
	for t, e := range r.m {
		out = append(out, t.String()+" ← "+e.by)
	}
	sort.Strings(out)
	return out
}

// ---------------------------------------------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------------------------------------------

// UserProvisioner creates per-user rows owned by a module inside the registration transaction (data-model.md §4.1:
// notification settings and the user guestbook are created with the user).
type UserProvisioner func(ctx context.Context, tx db.Querier, userID string) error

type namedProvisioner struct {
	name string
	fn   UserProvisioner
}

// Hooks are extension points filled by modules during construction.
type Hooks struct {
	mu           sync.Mutex
	provisioners []namedProvisioner
	exporters    []pdata.Exporter
	erasers      []pdata.Eraser
}

// NewHooks returns empty hooks.
func NewHooks() *Hooks { return &Hooks{} }

// SetUserProvisioner registers or replaces (same name) a provisioner. Order of first registration is kept.
func (h *Hooks) SetUserProvisioner(name string, fn UserProvisioner) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for i, p := range h.provisioners {
		if p.name == name {
			h.provisioners[i].fn = fn
			return
		}
	}
	h.provisioners = append(h.provisioners, namedProvisioner{name: name, fn: fn})
}

// ProvisionUser runs every provisioner in tx.
func (h *Hooks) ProvisionUser(ctx context.Context, tx db.Querier, userID string) error {
	h.mu.Lock()
	ps := append([]namedProvisioner(nil), h.provisioners...)
	h.mu.Unlock()
	for _, p := range ps {
		if err := p.fn(ctx, tx, userID); err != nil {
			return fmt.Errorf("provision %s: %w", p.name, err)
		}
	}
	return nil
}

// AddExporter registers or replaces (same Name) an exporter.
func (h *Hooks) AddExporter(e pdata.Exporter) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for i, x := range h.exporters {
		if x.Name() == e.Name() {
			h.exporters[i] = e
			return
		}
	}
	h.exporters = append(h.exporters, e)
}

// AddEraser registers or replaces (same Name) an eraser. Erasers run in first-registration order.
func (h *Hooks) AddEraser(e pdata.Eraser) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for i, x := range h.erasers {
		if x.Name() == e.Name() {
			h.erasers[i] = e
			return
		}
	}
	h.erasers = append(h.erasers, e)
}

// Exporters returns the registered exporters.
func (h *Hooks) Exporters() []pdata.Exporter {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]pdata.Exporter(nil), h.exporters...)
}

// Erasers returns the registered erasers.
func (h *Hooks) Erasers() []pdata.Eraser {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]pdata.Eraser(nil), h.erasers...)
}

// ---------------------------------------------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------------------------------------------

// SeedUser is a seeded account.
type SeedUser struct {
	ID          string
	Handle      string
	Email       string
	DisplayName string
	Roles       []string
}

// SeedContext is passed to Seeders.
type SeedContext struct {
	Deps     *Deps
	Password string              // the documented demo password (docs/ops/seed.md)
	Users    map[string]SeedUser // by handle
	Log      *slog.Logger
}

// User returns a seeded user by handle.
func (s *SeedContext) User(handle string) (SeedUser, bool) {
	u, ok := s.Users[handle]
	return u, ok
}
