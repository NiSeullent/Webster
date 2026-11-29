package perftest_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strconv"
	"sync"
	"testing"
	"time"

	"webster/server/internal/platform/config"
	"webster/server/internal/seed"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) {
	_ = sitestest.SampleNames // publishing runs the real compiler: sitestest makes testkit check wv.mjs first
	testkit.Main(m)
}

// Budgets (docs/ops/performance.md §4). They are for the 4-CPU development/CI machine with Postgres, Valkey, NATS,
// Meilisearch and S3 on the same host; WEBSTER_PERF_SCALE multiplies them on slower shared runners.
const (
	feedP95        = 150 * time.Millisecond
	siteP95        = 100 * time.Millisecond
	bundleP95      = 100 * time.Millisecond
	compileP95Ms   = 2000
	bundleMaxBytes = 64 << 10 // .wvb (gzip) of the largest seeded sample
	loadWorkers    = 8
	loadPerWorker  = 40
	maxErrorRate   = 0.0
	minSeededSites = 4
)

func scale() float64 {
	if v, err := strconv.ParseFloat(os.Getenv("WEBSTER_PERF_SCALE"), 64); err == nil && v > 0 {
		return v
	}
	return 1
}

type stats struct {
	n        int
	errs     int
	p50, p95 time.Duration
	max      time.Duration
}

func summarize(d []time.Duration, errs int) stats {
	sort.Slice(d, func(i, j int) bool { return d[i] < d[j] })
	q := func(p float64) time.Duration {
		if len(d) == 0 {
			return 0
		}
		return d[min(len(d)-1, int(float64(len(d))*p))]
	}
	return stats{n: len(d), errs: errs, p50: q(0.50), p95: q(0.95), max: q(1)}
}

// hammer sends loadWorkers × loadPerWorker GETs (paths round-robin) over keep-alive connections and returns the
// latency distribution of the 2xx responses.
func hammer(t *testing.T, base string, token string, paths []string) stats {
	t.Helper()
	client := &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: loadWorkers}, Timeout: 10 * time.Second}
	var mu sync.Mutex
	var lat []time.Duration
	errs := 0
	var wg sync.WaitGroup
	for w := 0; w < loadWorkers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < loadPerWorker; i++ {
				req, _ := http.NewRequest(http.MethodGet, base+paths[(w+i)%len(paths)], nil)
				if token != "" {
					req.Header.Set("Authorization", "Bearer "+token)
				}
				start := time.Now()
				res, err := client.Do(req)
				el := time.Since(start)
				ok := err == nil && res.StatusCode < 300
				if err == nil {
					_, _ = io.Copy(io.Discard, res.Body)
					res.Body.Close()
				}
				mu.Lock()
				if ok {
					lat = append(lat, el)
				} else {
					errs++
				}
				mu.Unlock()
			}
		}(w)
	}
	wg.Wait()
	return summarize(lat, errs)
}

type feedItem struct {
	Site struct {
		ID string `json:"id"`
	} `json:"site"`
	Build struct {
		BuildID string `json:"build_id"`
	} `json:"build"`
}

// TestPerformanceBudgets: `webster seed` on a fresh database (the six samples compiled by the real sandbox), then
// the compile-time p95 of those builds and a concurrent load of getFeed (anonymous and signed in), getPublicSite
// and getSiteBundle. Measured numbers are logged (go test -v) and recorded in docs/ops/performance.md.
func TestPerformanceBudgets(t *testing.T) {
	if testing.Short() {
		t.Skip("load test")
	}
	env := testkit.Start(t, testkit.Options{Workers: true, Configure: func(c *config.Config) { c.RateLimitScale = 0 }})
	if _, err := seed.Run(context.Background(), env.Deps, env.App.Modules, "", testkit.Logger()); err != nil {
		t.Fatal(err)
	}
	var items []feedItem
	env.Eventually(func() bool {
		var page struct {
			Items []feedItem `json:"items"`
		}
		env.Client().Get("/v1/feed?limit=50").Expect(http.StatusOK).JSON(&page)
		items = page.Items
		return len(items) >= minSeededSites
	}, 90*time.Second, "seeded sites in the feed")

	k := scale()
	report := map[string]any{}

	// Compile time of the seeded samples (site_builds.duration_ms, written by the compile module).
	rows, err := env.Deps.DB.Pool.Query(context.Background(), `SELECT (stats->>'duration_ms')::int, coalesce(bundle_bytes, 0) FROM site_builds WHERE kind = 'release' AND stats ? 'duration_ms'`)
	if err != nil {
		t.Fatal(err)
	}
	var ms []time.Duration
	maxBundle := 0
	for rows.Next() {
		var v, b int
		if err := rows.Scan(&v, &b); err != nil {
			t.Fatal(err)
		}
		ms = append(ms, time.Duration(v)*time.Millisecond)
		maxBundle = max(maxBundle, b)
	}
	rows.Close()
	if len(ms) < minSeededSites {
		t.Fatalf("only %d builds with a duration", len(ms))
	}
	cs := summarize(ms, 0)
	report["compile"] = map[string]any{"builds": cs.n, "p50_ms": cs.p50.Milliseconds(), "p95_ms": cs.p95.Milliseconds(), "max_ms": cs.max.Milliseconds()}
	report["bundle"] = map[string]any{"max_bytes": maxBundle}
	if maxBundle > bundleMaxBytes {
		t.Errorf("largest release bundle %d bytes > budget %d", maxBundle, bundleMaxBytes)
	}
	if cs.p95 > time.Duration(float64(compileP95Ms)*k)*time.Millisecond {
		t.Errorf("compile p95 %v > budget %dms", cs.p95, compileP95Ms)
	}

	viewer := env.NewUser()
	var sitePaths, bundlePaths []string
	for _, it := range items {
		sitePaths = append(sitePaths, "/v1/sites/"+it.Site.ID)
		bundlePaths = append(bundlePaths, fmt.Sprintf("/v1/sites/%s/builds/%s/bundle", it.Site.ID, it.Build.BuildID))
	}
	// Warm-up (connection pools, prepared statements, Valkey caches) is not measured.
	hammer(t, env.URL, "", []string{"/v1/feed?limit=10"})
	cases := []struct {
		name   string
		token  string
		paths  []string
		budget time.Duration
	}{
		{"getFeed anonymous", "", []string{"/v1/feed?limit=10"}, feedP95},
		{"getFeed signed in", viewer.Token, []string{"/v1/feed?limit=10"}, feedP95},
		{"getPublicSite", "", sitePaths, siteP95},
		{"getSiteBundle", "", bundlePaths, bundleP95},
	}
	for _, c := range cases {
		s := hammer(t, env.URL, c.token, c.paths)
		report[c.name] = map[string]any{"requests": s.n + s.errs, "errors": s.errs, "p50_ms": float64(s.p50.Microseconds()) / 1000, "p95_ms": float64(s.p95.Microseconds()) / 1000, "max_ms": float64(s.max.Microseconds()) / 1000}
		if float64(s.errs) > maxErrorRate*float64(s.n+s.errs) {
			t.Errorf("%s: %d failed requests", c.name, s.errs)
		}
		if b := time.Duration(float64(c.budget) * k); s.p95 > b {
			t.Errorf("%s: p95 %v > budget %v (concurrency %d)", c.name, s.p95, b, loadWorkers)
		}
	}
	out, _ := json.MarshalIndent(report, "", "  ")
	t.Logf("performance (concurrency %d, %d requests per case):\n%s", loadWorkers, loadWorkers*loadPerWorker, out)
}
