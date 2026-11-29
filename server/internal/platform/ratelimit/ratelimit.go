// Package ratelimit implements the rate-limit classes of server-modules.md §5 as GCRA on Valkey
// (key `<ns>:rl:<class>:<window>:<subject>`). Several windows of a class are checked and committed atomically.
package ratelimit

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"webster/server/internal/platform/cache"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/reqctx"
)

// Window is one limit of a class.
type Window struct {
	Name   string
	Limit  int
	Period time.Duration
}

// Class is a named set of windows.
type Class struct {
	Name string
	// Windows apply to authenticated subjects; Anon (when set) replaces them for anonymous subjects.
	Windows []Window
	Anon    []Window
	// FailClosed denies requests when Valkey is unavailable (auth, checkout); others fail open.
	FailClosed bool
	// ByIP forces the client IP as subject even for authenticated callers.
	ByIP bool
}

func w(name string, limit int, period time.Duration) Window {
	return Window{Name: name, Limit: limit, Period: period}
}

// Classes is the table of server-modules.md §5, plus the sub-limits modules apply themselves.
var Classes = map[string]Class{
	"auth": {Name: "auth", Windows: []Window{w("m", 10, time.Minute)}, FailClosed: true, ByIP: true},
	"auth_login": {Name: "auth_login", Windows: []Window{w("m", 5, time.Minute), w("h", 20, time.Hour)},
		FailClosed: true},
	"read":                {Name: "read", Windows: []Window{w("m", 600, time.Minute)}, Anon: []Window{w("m", 300, time.Minute)}},
	"write":               {Name: "write", Windows: []Window{w("m", 120, time.Minute), w("d", 2000, 24*time.Hour)}},
	"social":              {Name: "social", Windows: []Window{w("m", 120, time.Minute), w("d", 1000, 24*time.Hour)}},
	"friend_request":      {Name: "friend_request", Windows: []Window{w("d", 30, 24*time.Hour)}},
	"comment":             {Name: "comment", Windows: []Window{w("m", 20, time.Minute), w("d", 300, 24*time.Hour)}},
	"dm":                  {Name: "dm", Windows: []Window{w("m", 60, time.Minute)}},
	"dm_new_conversation": {Name: "dm_new_conversation", Windows: []Window{w("h", 30, time.Hour)}},
	"dm_request":          {Name: "dm_request", Windows: []Window{w("d", 20, 24*time.Hour)}},
	"guestbook":           {Name: "guestbook", Windows: []Window{w("m", 10, time.Minute), w("d", 100, 24*time.Hour)}},
	"form":                {Name: "form", Windows: []Window{w("m", 10, time.Minute), w("d", 100, 24*time.Hour)}},
	"report":              {Name: "report", Windows: []Window{w("h", 10, time.Hour), w("d", 50, 24*time.Hour)}},
	"studio":              {Name: "studio", Windows: []Window{w("m", 300, time.Minute)}},
	"compile":             {Name: "compile", Windows: []Window{w("m", 30, time.Minute)}},
	"publish":             {Name: "publish", Windows: []Window{w("m", 10, time.Minute), w("d", 100, 24*time.Hour)}},
	"upload":              {Name: "upload", Windows: []Window{w("h", 60, time.Hour)}},
	// media_render: image variant cache misses (getAssetContent renders); past it the original is delivered.
	"media_render": {Name: "media_render", Windows: []Window{w("m", 240, time.Minute)}, Anon: []Window{w("m", 60, time.Minute)}},
	"signal":       {Name: "signal", Windows: []Window{w("m", 60, time.Minute)}},
	"search":       {Name: "search", Windows: []Window{w("m", 60, time.Minute)}},
	"checkout":     {Name: "checkout", Windows: []Window{w("m", 10, time.Minute), w("d", 50, 24*time.Hour)}, FailClosed: true},
	"export":       {Name: "export", Windows: []Window{w("d", 1, 24*time.Hour)}},
	"admin":        {Name: "admin", Windows: []Window{w("m", 300, time.Minute)}},
}

// Result of a check.
type Result struct {
	Allowed      bool
	Limit        int
	Remaining    int
	ResetSec     int
	RetryAfterMs int64
}

// Limiter checks classes against Valkey.
type Limiter struct {
	c     *cache.Cache
	scale float64
	log   *slog.Logger
}

// New returns a limiter. scale multiplies every limit (0 disables limiting entirely).
func New(c *cache.Cache, scale float64, log *slog.Logger) *Limiter {
	return &Limiter{c: c, scale: scale, log: log}
}

// GCRA over N windows: all-or-nothing. Values are integer milliseconds.
var script = redis.NewScript(`
local now = tonumber(ARGV[1])
local n = #KEYS
local tats = {}
local deny = 0
local lim, rem, reset = 0, -1, 0
for i = 1, n do
  local period = tonumber(ARGV[2*i])
  local limit = tonumber(ARGV[2*i+1])
  local T = math.max(1, math.floor(period / limit))
  local tat = tonumber(redis.call('GET', KEYS[i]) or now)
  if tat < now then tat = now end
  local new_tat = tat + T
  local allow_at = new_tat - period
  if allow_at > now then
    if allow_at - now > deny then deny = allow_at - now end
  end
  tats[i] = new_tat
  local r = math.floor((period - (new_tat - now)) / T)
  if r < 0 then r = 0 end
  if rem < 0 or r < rem then
    rem = r
    lim = limit
    reset = math.ceil((new_tat - now) / 1000)
  end
end
if deny > 0 then
  return {0, deny, lim, 0, reset}
end
for i = 1, n do
  redis.call('SET', KEYS[i], string.format('%d', tats[i]), 'PX', math.max(1, tats[i] - now))
end
return {1, 0, lim, rem, reset}
`)

// Allow consumes one unit of class for subject. subject is a user id, "ip:<addr>" or any module-specific key.
func (l *Limiter) Allow(ctx context.Context, class, subject string, anonymous bool) (Result, error) {
	cl, ok := Classes[class]
	if !ok {
		return Result{Allowed: true}, fmt.Errorf("ratelimit: unknown class %q", class)
	}
	if l.scale == 0 {
		return Result{Allowed: true, Limit: 0, Remaining: 0}, nil
	}
	wins := cl.Windows
	if anonymous && len(cl.Anon) > 0 {
		wins = cl.Anon
	}
	keys := make([]string, len(wins))
	args := make([]any, 0, 1+2*len(wins))
	args = append(args, time.Now().UnixMilli())
	for i, win := range wins {
		keys[i] = l.c.Key("rl", class, win.Name, subject)
		limit := int(math.Ceil(float64(win.Limit) * l.scale))
		if limit < 1 {
			limit = 1
		}
		args = append(args, win.Period.Milliseconds(), limit)
	}
	vals, err := script.Run(ctx, l.c.Client, keys, args...).Int64Slice()
	if err != nil {
		if cl.FailClosed {
			return Result{Allowed: false, RetryAfterMs: 1000}, fmt.Errorf("ratelimit: valkey unavailable (fail closed): %w", err)
		}
		if l.log != nil {
			l.log.WarnContext(ctx, "rate limiter unavailable, failing open", "class", class, "err", err)
		}
		return Result{Allowed: true}, nil
	}
	return Result{Allowed: vals[0] == 1, RetryAfterMs: vals[1], Limit: int(vals[2]), Remaining: int(vals[3]),
		ResetSec: int(vals[4])}, nil
}

// Check is Allow with an HTTP error: 429 rate_limited (with Retry-After) or 503 unavailable when failing closed.
func (l *Limiter) Check(ctx context.Context, class, subject string, anonymous bool) (Result, error) {
	res, err := l.Allow(ctx, class, subject, anonymous)
	if err != nil && !res.Allowed {
		return res, httpx.ErrUnavailable("Rate limiter unavailable.").WithCause(err)
	}
	if !res.Allowed {
		return res, httpx.ErrRateLimited(res.RetryAfterMs)
	}
	return res, nil
}

// SubjectIP returns the rate-limit subject for an IP: the address, or its /64 for IPv6.
func SubjectIP(ip string) string {
	p := net.ParseIP(ip)
	if p == nil {
		return "ip:unknown"
	}
	if p.To4() == nil {
		return "ip6:" + p.Mask(net.CIDRMask(64, 128)).String()
	}
	return "ip:" + p.String()
}

// Subject returns the default subject for a request context: the user id when authenticated, else the client IP.
func Subject(ctx context.Context, byIP bool) (subject string, anonymous bool) {
	v := reqctx.Viewer(ctx)
	if v.UserID != "" && !byIP {
		return v.UserID, false
	}
	return SubjectIP(reqctx.MetaFrom(ctx).IP), v.UserID == ""
}

// Middleware applies the operation's x-rate-limit-class and sets RateLimit-* headers.
func (l *Limiter) Middleware() httpx.OpMiddleware {
	return func(op *httpx.Operation, opts httpx.OpOptions, next http.Handler) http.Handler {
		if opts.NoRateLimit {
			return next
		}
		cl, ok := Classes[op.RateClass]
		if !ok {
			panic(fmt.Sprintf("ratelimit: operation %s uses unknown class %q", op.ID, op.RateClass))
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			subj, anon := Subject(r.Context(), cl.ByIP)
			res, err := l.Check(r.Context(), cl.Name, subj, anon)
			if res.Limit > 0 {
				h := w.Header()
				h.Set("RateLimit-Limit", strconv.Itoa(res.Limit))
				h.Set("RateLimit-Remaining", strconv.Itoa(res.Remaining))
				h.Set("RateLimit-Reset", strconv.Itoa(res.ResetSec))
			}
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// Reset removes every window of class for subject (used after a successful login and by tests).
func (l *Limiter) Reset(ctx context.Context, class, subject string) error {
	cl, ok := Classes[class]
	if !ok {
		return nil
	}
	var keys []string
	for _, win := range append(append([]Window{}, cl.Windows...), cl.Anon...) {
		keys = append(keys, l.c.Key("rl", class, win.Name, subject))
	}
	return l.c.Del(ctx, keys...).Err()
}
