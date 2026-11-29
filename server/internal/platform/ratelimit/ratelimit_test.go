package ratelimit_test

import (
	"context"
	"sync"
	"testing"

	"webster/server/internal/kernel"
	"webster/server/internal/platform/cache"
	"webster/server/internal/platform/ratelimit"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func TestGCRAWindowsAtomicAndConcurrent(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Factories: []kernel.Factory{}})
	l := ratelimit.New(env.Deps.Cache, 1, testkit.Logger())
	ctx := context.Background()
	// report: 10/h and 50/day; exactly 10 of 25 concurrent calls are admitted.
	var mu sync.Mutex
	allowed := 0
	var wg sync.WaitGroup
	for i := 0; i < 25; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, err := l.Allow(ctx, "report", "usr_conc", false)
			if err != nil {
				t.Error(err)
			}
			if r.Allowed {
				mu.Lock()
				allowed++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if allowed != 10 {
		t.Fatalf("admitted %d, want 10", allowed)
	}
	r, _ := l.Allow(ctx, "report", "usr_conc", false)
	if r.Allowed || r.RetryAfterMs <= 0 {
		t.Fatalf("denial: %+v", r)
	}
	// A denial in one window does not consume the others (all-or-nothing commit).
	if err := l.Reset(ctx, "report", "usr_conc"); err != nil {
		t.Fatal(err)
	}
	if r, _ := l.Allow(ctx, "report", "usr_conc", false); !r.Allowed || r.Limit != 10 || r.Remaining != 9 {
		t.Fatalf("after reset: %+v", r)
	}
	// Subjects are independent; anonymous read uses the anonymous window.
	if r, _ := l.Allow(ctx, "read", "ip:192.0.2.1", true); r.Limit != 300 {
		t.Fatalf("anonymous read: %+v", r)
	}
	if _, err := l.Allow(ctx, "nope", "x", false); err == nil {
		t.Fatal("unknown class accepted")
	}
	if ratelimit.SubjectIP("2001:db8:1:2:3:4:5:6") != ratelimit.SubjectIP("2001:db8:1:2:ffff::1") {
		t.Fatal("IPv6 subjects must be /64")
	}
	// Disabled limiter.
	off := ratelimit.New(env.Deps.Cache, 0, testkit.Logger())
	for i := 0; i < 20; i++ {
		if r, _ := off.Allow(ctx, "export", "u", false); !r.Allowed {
			t.Fatal("scale 0 must disable limiting")
		}
	}
}

func TestFailOpenAndClosed(t *testing.T) {
	c, _ := cache.Open(context.Background(), "redis://127.0.0.1:1/0", "x")
	l := ratelimit.New(c, 1, testkit.Logger())
	ctx := context.Background()
	if r, _ := l.Allow(ctx, "read", "u", false); !r.Allowed {
		t.Fatal("read must fail open")
	}
	if r, err := l.Allow(ctx, "auth", "u", false); r.Allowed || err == nil {
		t.Fatal("auth must fail closed")
	}
	if _, err := l.Check(ctx, "checkout", "u", false); err == nil {
		t.Fatal("checkout must fail closed")
	}
}
