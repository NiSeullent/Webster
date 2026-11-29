package app_test

import (
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/platform/config"
	"webster/server/internal/testkit"
)

// TestAPISecurityHeaders (A10 S2): every API response — JSON, errors, 404s of the mux, redirects — carries
// nosniff, a deny-all CSP with frame-ancestors 'none', X-Frame-Options and a Referrer-Policy; HSTS is sent when the
// deployment is HTTPS (config.HSTS, default: production with an https public URL).
func TestAPISecurityHeaders(t *testing.T) {
	check := func(t *testing.T, env *testkit.Env, hsts bool) {
		t.Helper()
		for _, p := range []string{"/healthz", "/v1/feed?limit=1", "/v1/auth/me", "/v1/no-such-route", "/v1/openapi.yaml"} {
			res, err := http.Get(env.URL + p)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			h := res.Header
			if h.Get("X-Content-Type-Options") != "nosniff" || h.Get("X-Frame-Options") != "DENY" ||
				h.Get("Referrer-Policy") != "strict-origin-when-cross-origin" {
				t.Errorf("%s: headers %v", p, h)
			}
			csp := h.Get("Content-Security-Policy")
			if !strings.Contains(csp, "default-src 'none'") || !strings.Contains(csp, "frame-ancestors 'none'") {
				t.Errorf("%s: CSP %q", p, csp)
			}
			if got := h.Get("Strict-Transport-Security"); (got != "") != hsts || (hsts && !strings.Contains(got, "max-age=31536000")) {
				t.Errorf("%s: HSTS %q (want %v)", p, got, hsts)
			}
		}
	}
	t.Run("development", func(t *testing.T) { check(t, testkit.Start(t), false) })
	t.Run("https", func(t *testing.T) {
		check(t, testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.HSTS = true }}), true)
	})
	t.Run("defaults", func(t *testing.T) {
		get := func(env map[string]string) *config.Config {
			base := map[string]string{"WEBSTER_SECRET_KEY": strings.Repeat("k", 40)}
			for k, v := range env {
				base[k] = v
			}
			c, err := config.LoadFrom(func(k string) string { return base[k] })
			if err != nil {
				t.Fatal(err)
			}
			return c
		}
		if get(map[string]string{"WEBSTER_ENV": "production", "WEBSTER_PUBLIC_URL": "https://webster.example"}).HSTS != true {
			t.Error("production https: HSTS off")
		}
		if get(map[string]string{"WEBSTER_ENV": "production", "WEBSTER_PUBLIC_URL": "http://localhost"}).HSTS {
			t.Error("production http: HSTS on")
		}
		if get(map[string]string{"WEBSTER_PUBLIC_URL": "https://webster.example"}).HSTS {
			t.Error("development: HSTS on")
		}
	})
}
