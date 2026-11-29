// Package config loads the server configuration from WEBSTER_* environment variables.
// Every variable is documented in deploy/.env.example and docs/ops/configuration.md.
package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// Version is the build version, set with -ldflags "-X webster/server/internal/platform/config.Version=…".
var Version = "dev"

// Config is the complete server configuration.
type Config struct {
	Env       string // development | test | production
	Namespace string // WEBSTER_NAMESPACE: prefixes NATS subjects/streams, Valkey keys, Meili indexes, bucket

	HTTPAddr        string
	PublicURL       string   // externally visible base URL of the API/web origin, e.g. https://webster.example
	AllowedOrigins  []string // CORS + CSRF origin allow-list (ADR-0304)
	TrustedProxies  []*net.IPNet
	CookieSecure    bool
	CookieDomain    string
	HSTS            bool   // WEBSTER_HSTS: send Strict-Transport-Security (default: production with an https public URL)
	SecretKey       []byte // HMAC key for cursors and anonymous ids
	ShutdownTimeout time.Duration

	DatabaseURL          string
	DBMaxConns           int32
	AutoMigrate          bool
	ValkeyURL            string
	NATSURL              string
	MeiliURL             string
	MeiliKey             string
	S3Endpoint           string
	S3PublicURL          string // endpoint used for signed URLs handed to clients (defaults to S3Endpoint)
	S3AccessKey          string
	S3SecretKey          string
	S3Region             string
	S3UseSSL             bool
	S3Bucket             string
	MediaCDNURL          string // optional public CDN base for public-scope assets (<cdn>/<storage_key>)
	LogLevel             string
	LogFormat            string // json | text
	RunWorkers           bool   // serve also runs the outbox relay and consumers
	RunScheduler         bool   // serve also runs the leader-elected scheduler
	PushProvider         string // noop | log
	PaymentProvider      string // noop | log | fake
	PaymentWebhookSecret string

	Argon2MemoryKiB uint32
	Argon2Time      uint32
	Argon2Threads   uint8

	RateLimitScale float64 // multiplies every limit (tests use large values); 0 disables limiting
	UserQuotaBytes int64
	CompileWorkers int
	WVBinary       string // path of the `wv` CLI used by the compile sandbox (A07); legacy, see WVCLI
	WVCLI          string // WEBSTER_WV_CLI: self-contained packages/cli/dist/wv.mjs run as `node <WVCLI>` (A07, ADR-0651)
	NodeBinary     string // WEBSTER_NODE_BIN: node executable for the compile sandbox (A07)
	// CompileIsolation (WEBSTER_COMPILE_ISOLATION): "require" (default) refuses to compile without the seccomp filter
	// and node's permission model; "best-effort" is an explicit operator override (ADR-0832, docs/ops/compile-sandbox.md).
	CompileIsolation string
	// Studio AI Mode (A07b, ADR-0653). AIProvider: "local" (built-in deterministic generator, default) or
	// "anthropic" (Claude via the Messages API; needs AIAPIKey).
	AIProvider    string
	AIAPIKey      string // WEBSTER_AI_API_KEY (secret; never logged)
	AIModel       string // WEBSTER_AI_MODEL, default claude-opus-5-5
	AIBaseURL     string // WEBSTER_AI_BASE_URL: provider endpoint override (tests use an HTTP stub)
	AIDailyQuota  int    // WEBSTER_AI_DAILY_QUOTA: suggestions per user per UTC day (default 50)
	AIMaxAttempts int    // WEBSTER_AI_MAX_ATTEMPTS: generation + repair rounds per suggestion (default 3)
	AITimeout     time.Duration
	ExportTTL     time.Duration
	DeletionGrace time.Duration
	SeedPassword  string

	// App association (share module, A08): /.well-known/apple-app-site-association and /.well-known/assetlinks.json.
	IOSAppIDs         []string // WEBSTER_IOS_APP_IDS: "<TeamID>.<bundle id>", comma separated; empty = no AASA (404)
	AndroidPackage    string   // WEBSTER_ANDROID_PACKAGE: application id; empty = no assetlinks.json (404)
	AndroidCertSHA256 []string // WEBSTER_ANDROID_CERT_SHA256: signing cert fingerprints "AB:CD:…", comma separated
}

// Load reads the configuration from the environment.
func Load() (*Config, error) { return LoadFrom(os.Getenv) }

// LoadFrom reads the configuration through getenv (tests pass a map lookup).
func LoadFrom(getenv func(string) string) (*Config, error) {
	e := env{get: getenv}
	c := &Config{}
	c.Env = e.str("WEBSTER_ENV", "development")
	c.Namespace = strings.ToLower(e.str("WEBSTER_NAMESPACE", ""))
	c.HTTPAddr = e.str("WEBSTER_HTTP_ADDR", ":8080")
	c.PublicURL = strings.TrimRight(e.str("WEBSTER_PUBLIC_URL", "http://localhost:8080"), "/")
	c.AllowedOrigins = e.list("WEBSTER_ALLOWED_ORIGINS", []string{"http://localhost:3000", c.PublicURL})
	c.CookieSecure = e.bool("WEBSTER_COOKIE_SECURE", c.Env == "production")
	c.CookieDomain = e.str("WEBSTER_COOKIE_DOMAIN", "")
	c.HSTS = e.bool("WEBSTER_HSTS", c.Env == "production" && strings.HasPrefix(c.PublicURL, "https://"))
	c.ShutdownTimeout = e.dur("WEBSTER_SHUTDOWN_TIMEOUT", 20*time.Second)

	secret := e.str("WEBSTER_SECRET_KEY", "")
	if secret == "" {
		if c.Env == "production" {
			e.fail("WEBSTER_SECRET_KEY is required in production (32+ random bytes, e.g. `openssl rand -hex 32`)")
		}
		secret = "insecure-development-secret-key-change-me"
	}
	if c.Env == "production" && len(secret) < 32 {
		e.fail("WEBSTER_SECRET_KEY must be at least 32 characters")
	}
	c.SecretKey = []byte(secret)

	for _, cidr := range e.list("WEBSTER_TRUSTED_PROXIES", nil) {
		if !strings.Contains(cidr, "/") {
			if strings.Contains(cidr, ":") {
				cidr += "/128"
			} else {
				cidr += "/32"
			}
		}
		_, n, err := net.ParseCIDR(cidr)
		if err != nil {
			e.fail(fmt.Sprintf("WEBSTER_TRUSTED_PROXIES: %v", err))
			continue
		}
		c.TrustedProxies = append(c.TrustedProxies, n)
	}

	c.DatabaseURL = e.str("WEBSTER_DATABASE_URL", "postgres://webster:webster@localhost:5432/webster?sslmode=disable")
	c.DBMaxConns = int32(e.int("WEBSTER_DB_MAX_CONNS", 20))
	c.AutoMigrate = e.bool("WEBSTER_AUTO_MIGRATE", c.Env != "production")
	c.ValkeyURL = e.str("WEBSTER_VALKEY_URL", "redis://localhost:6379/0")
	c.NATSURL = e.str("WEBSTER_NATS_URL", "nats://localhost:4222")
	c.MeiliURL = e.str("WEBSTER_MEILI_URL", "http://localhost:7700")
	c.MeiliKey = e.str("WEBSTER_MEILI_KEY", "")
	c.S3Endpoint = e.str("WEBSTER_S3_ENDPOINT", "localhost:8333")
	c.S3PublicURL = e.str("WEBSTER_S3_PUBLIC_URL", "")
	c.S3AccessKey = e.str("WEBSTER_S3_ACCESS_KEY", "")
	c.S3SecretKey = e.str("WEBSTER_S3_SECRET_KEY", "")
	c.S3Region = e.str("WEBSTER_S3_REGION", "us-east-1")
	c.S3UseSSL = e.bool("WEBSTER_S3_USE_SSL", false)
	defBucket := "webster"
	if c.Namespace != "" {
		defBucket = "webster-" + c.Namespace
	}
	c.S3Bucket = e.str("WEBSTER_S3_BUCKET", defBucket)
	c.MediaCDNURL = strings.TrimRight(e.str("WEBSTER_MEDIA_CDN_URL", ""), "/")
	c.LogLevel = e.str("WEBSTER_LOG_LEVEL", "info")
	c.LogFormat = e.str("WEBSTER_LOG_FORMAT", map[bool]string{true: "json", false: "text"}[c.Env == "production"])
	c.RunWorkers = e.bool("WEBSTER_RUN_WORKERS", true)
	c.RunScheduler = e.bool("WEBSTER_RUN_SCHEDULER", true)
	c.PushProvider = e.str("WEBSTER_PUSH_PROVIDER", "log")
	c.PaymentProvider = e.str("WEBSTER_PAYMENT_PROVIDER", "noop")
	c.PaymentWebhookSecret = e.str("WEBSTER_PAYMENT_WEBHOOK_SECRET", "")

	c.Argon2MemoryKiB = uint32(e.int("WEBSTER_ARGON2_MEMORY_KIB", 64*1024))
	c.Argon2Time = uint32(e.int("WEBSTER_ARGON2_TIME", 3))
	c.Argon2Threads = uint8(e.int("WEBSTER_ARGON2_THREADS", 2))

	c.RateLimitScale = e.float("WEBSTER_RATE_LIMIT_SCALE", 1)
	c.UserQuotaBytes = int64(e.int("WEBSTER_USER_QUOTA_BYTES", 2<<30))
	c.CompileWorkers = e.int("WEBSTER_COMPILE_WORKERS", 0)
	c.WVBinary = e.str("WEBSTER_WV_BIN", "wv")
	c.WVCLI = e.str("WEBSTER_WV_CLI", "")
	c.NodeBinary = e.str("WEBSTER_NODE_BIN", "node")
	c.CompileIsolation = strings.ToLower(e.str("WEBSTER_COMPILE_ISOLATION", "require"))
	c.AIProvider = strings.ToLower(e.str("WEBSTER_AI_PROVIDER", "local"))
	c.AIAPIKey = e.str("WEBSTER_AI_API_KEY", "")
	c.AIModel = e.str("WEBSTER_AI_MODEL", "claude-opus-5-5")
	c.AIBaseURL = e.str("WEBSTER_AI_BASE_URL", "")
	c.AIDailyQuota = e.int("WEBSTER_AI_DAILY_QUOTA", 50)
	c.AIMaxAttempts = e.int("WEBSTER_AI_MAX_ATTEMPTS", 3)
	c.AITimeout = e.dur("WEBSTER_AI_TIMEOUT", 120*time.Second)
	c.ExportTTL = e.dur("WEBSTER_EXPORT_TTL", 7*24*time.Hour)
	c.DeletionGrace = e.dur("WEBSTER_DELETION_GRACE", 14*24*time.Hour)
	c.SeedPassword = e.str("WEBSTER_SEED_PASSWORD", "")
	c.IOSAppIDs = e.list("WEBSTER_IOS_APP_IDS", nil)
	c.AndroidPackage = e.str("WEBSTER_ANDROID_PACKAGE", "")
	c.AndroidCertSHA256 = e.list("WEBSTER_ANDROID_CERT_SHA256", nil)

	if c.Namespace != "" && !validNamespace(c.Namespace) {
		e.fail("WEBSTER_NAMESPACE must match [a-z][a-z0-9]{0,15}")
	}
	switch c.Env {
	case "development", "test", "production":
	default:
		e.fail("WEBSTER_ENV must be development, test or production")
	}
	if c.CompileIsolation != "require" && c.CompileIsolation != "best-effort" {
		e.fail("WEBSTER_COMPILE_ISOLATION must be require or best-effort")
	}
	if c.LogFormat != "json" && c.LogFormat != "text" {
		e.fail("WEBSTER_LOG_FORMAT must be json or text")
	}
	if _, err := url.Parse(c.PublicURL); err != nil {
		e.fail("WEBSTER_PUBLIC_URL: " + err.Error())
	}
	if len(e.errs) > 0 {
		return nil, errors.Join(e.errs...)
	}
	return c, nil
}

// Production reports whether the server runs with production defaults.
func (c *Config) Production() bool { return c.Env == "production" }

func validNamespace(s string) bool {
	if len(s) == 0 || len(s) > 16 || s[0] < 'a' || s[0] > 'z' {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9') {
			return false
		}
	}
	return true
}

type env struct {
	get  func(string) string
	errs []error
}

func (e *env) fail(msg string) { e.errs = append(e.errs, errors.New(msg)) }

func (e *env) str(k, def string) string {
	if v := strings.TrimSpace(e.get(k)); v != "" {
		return v
	}
	return def
}

func (e *env) list(k string, def []string) []string {
	v := strings.TrimSpace(e.get(k))
	if v == "" {
		return def
	}
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, strings.TrimRight(p, "/"))
		}
	}
	return out
}

func (e *env) bool(k string, def bool) bool {
	v := strings.TrimSpace(e.get(k))
	if v == "" {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		e.fail(fmt.Sprintf("%s: not a boolean: %q", k, v))
	}
	return b
}

func (e *env) int(k string, def int) int {
	v := strings.TrimSpace(e.get(k))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		e.fail(fmt.Sprintf("%s: not an integer: %q", k, v))
	}
	return n
}

func (e *env) float(k string, def float64) float64 {
	v := strings.TrimSpace(e.get(k))
	if v == "" {
		return def
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil {
		e.fail(fmt.Sprintf("%s: not a number: %q", k, v))
	}
	return f
}

func (e *env) dur(k string, def time.Duration) time.Duration {
	v := strings.TrimSpace(e.get(k))
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		e.fail(fmt.Sprintf("%s: not a duration: %q", k, v))
	}
	return d
}
