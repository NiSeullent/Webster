// Package health implements /healthz and /readyz (operations healthz, readyz).
package health

import (
	"context"
	"net/http"
	"sync"
	"time"

	"webster/server/internal/platform/httpx"
)

// Check probes one dependency.
type Check func(ctx context.Context) error

// DependencyCheck is the OpenAPI DependencyCheck.
type DependencyCheck struct {
	Status    string `json:"status"` // ok | degraded | fail
	LatencyMs int64  `json:"latency_ms"`
	Error     string `json:"error,omitempty"`
}

// Readiness is the OpenAPI Readiness body.
type Readiness struct {
	Status string                     `json:"status"` // ready | degraded | not_ready
	Checks map[string]DependencyCheck `json:"checks"`
}

// Probes holds the dependency checks. Critical failures (postgres, nats, storage) make the instance not ready;
// optional ones (valkey, search) only degrade it (OpenAPI readyz).
type Probes struct {
	Version  string
	Started  time.Time
	Postgres Check
	Valkey   Check
	NATS     Check
	Storage  Check
	Search   Check
}

// Ready runs all checks concurrently with a 2 s budget.
func (p *Probes) Ready(ctx context.Context) Readiness {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	type item struct {
		name     string
		check    Check
		critical bool
	}
	items := []item{{"postgres", p.Postgres, true}, {"nats", p.NATS, true}, {"storage", p.Storage, true},
		{"valkey", p.Valkey, false}, {"search", p.Search, false}}
	out := Readiness{Status: "ready", Checks: map[string]DependencyCheck{}}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, it := range items {
		wg.Add(1)
		go func(it item) {
			defer wg.Done()
			start := time.Now()
			var err error
			if it.check == nil {
				err = errNotConfigured
			} else {
				err = it.check(ctx)
			}
			dc := DependencyCheck{Status: "ok", LatencyMs: time.Since(start).Milliseconds()}
			if err != nil {
				dc.Error = err.Error()
				if it.critical {
					dc.Status = "fail"
				} else {
					dc.Status = "degraded"
				}
			}
			mu.Lock()
			out.Checks[it.name] = dc
			mu.Unlock()
		}(it)
	}
	wg.Wait()
	for _, it := range items {
		switch c := out.Checks[it.name]; {
		case c.Status == "fail":
			out.Status = "not_ready"
		case c.Status == "degraded" && out.Status == "ready":
			out.Status = "degraded"
		}
	}
	return out
}

type cfgErr string

func (e cfgErr) Error() string { return string(e) }

const errNotConfigured = cfgErr("not configured")

// Register installs the two operations.
func Register(r *httpx.Router, p *Probes) {
	r.Handle("healthz", func(w http.ResponseWriter, _ *http.Request) {
		httpx.JSON(w, http.StatusOK, map[string]any{"status": "ok", "version": p.Version,
			"uptime_sec": int64(time.Since(p.Started).Seconds())})
	}, httpx.WithoutRateLimit())
	r.Handle("readyz", func(w http.ResponseWriter, req *http.Request) {
		res := p.Ready(req.Context())
		if res.Status == "not_ready" {
			e := httpx.ErrUnavailable("Not ready.").WithDetail("status", res.Status).WithDetail("checks", res.Checks)
			httpx.WriteError(w, req, e)
			return
		}
		httpx.JSON(w, http.StatusOK, res)
	}, httpx.WithoutRateLimit())
}
