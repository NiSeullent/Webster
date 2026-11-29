package config

import "testing"

func load(m map[string]string) (*Config, error) {
	return LoadFrom(func(k string) string { return m[k] })
}

func TestDefaultsAndValidation(t *testing.T) {
	c, err := load(map[string]string{"WEBSTER_NAMESPACE": "a04"})
	if err != nil {
		t.Fatal(err)
	}
	if c.S3Bucket != "webster-a04" || c.Argon2MemoryKiB != 65536 || c.Argon2Time != 3 || c.Argon2Threads != 2 ||
		!c.AutoMigrate || c.CookieSecure || c.RateLimitScale != 1 {
		t.Fatalf("defaults: %+v", c)
	}
	if _, err := load(map[string]string{"WEBSTER_ENV": "production"}); err == nil {
		t.Fatal("production without a secret key")
	}
	p, err := load(map[string]string{"WEBSTER_ENV": "production", "WEBSTER_SECRET_KEY": "0123456789abcdef0123456789abcdef"})
	if err != nil || !p.CookieSecure || p.AutoMigrate || p.LogFormat != "json" {
		t.Fatalf("production defaults: %+v %v", p, err)
	}
	for _, bad := range []map[string]string{{"WEBSTER_NAMESPACE": "A-04"}, {"WEBSTER_DB_MAX_CONNS": "many"},
		{"WEBSTER_TRUSTED_PROXIES": "not-a-cidr"}, {"WEBSTER_ENV": "staging"}, {"WEBSTER_RUN_WORKERS": "perhaps"},
		{"WEBSTER_COMPILE_ISOLATION": "off"}} {
		if _, err := load(bad); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
	c, _ = load(map[string]string{"WEBSTER_TRUSTED_PROXIES": "10.0.0.0/8, 127.0.0.1", "WEBSTER_ALLOWED_ORIGINS": "https://a.example/, https://b.example"})
	if len(c.TrustedProxies) != 2 || c.AllowedOrigins[0] != "https://a.example" {
		t.Fatalf("lists: %+v", c)
	}
}
