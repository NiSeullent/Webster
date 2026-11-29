package httpx

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"runtime/debug"
	"slices"
	"strings"
	"time"

	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/reqctx"
)

var requestIDShape = regexp.MustCompile(`^[A-Za-z0-9_.:-]{8,64}$`)

// opHolderKey carries a *string that the router fills with the matched operationId (for the access log, which
// wraps the router).
type opHolderKey struct{}

// ClientIP resolves the client address. X-Forwarded-For is honoured only when the direct peer is a trusted proxy;
// the right-most untrusted address in the chain is used.
func ClientIP(r *http.Request, trusted []*net.IPNet) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer := net.ParseIP(host)
	if peer == nil {
		return ""
	}
	if !ipIn(peer, trusted) {
		return peer.String()
	}
	xff := r.Header.Get("X-Forwarded-For")
	if xff == "" {
		return peer.String()
	}
	parts := strings.Split(xff, ",")
	for i := len(parts) - 1; i >= 0; i-- {
		ip := net.ParseIP(strings.TrimSpace(parts[i]))
		if ip == nil {
			continue
		}
		if !ipIn(ip, trusted) || i == 0 {
			return ip.String()
		}
	}
	return peer.String()
}

func ipIn(ip net.IP, nets []*net.IPNet) bool {
	for _, n := range nets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

// RequestMeta assigns the request id (an inbound X-Request-Id of a safe shape is kept), resolves the client IP and
// stores both in the context. The id is echoed in X-Request-Id.
func RequestMeta(trusted []*net.IPNet, log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			rid := r.Header.Get("X-Request-Id")
			if !requestIDShape.MatchString(rid) {
				rid = ids.New(ids.Request)
			}
			ua := r.UserAgent()
			if len(ua) > 512 {
				ua = ua[:512]
			}
			m := reqctx.Meta{RequestID: rid, IP: ClientIP(r, trusted), UserAgent: ua,
				Traceparent: r.Header.Get("traceparent")}
			w.Header().Set("X-Request-Id", rid)
			ctx := reqctx.WithMeta(r.Context(), m)
			ctx = WithLogger(ctx, log)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// StatusRecorder captures the status and size written by a handler.
type StatusRecorder struct {
	http.ResponseWriter
	Status int
	Bytes  int64
}

func (s *StatusRecorder) WriteHeader(code int) {
	if s.Status == 0 {
		s.Status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *StatusRecorder) Write(b []byte) (int, error) {
	if s.Status == 0 {
		s.Status = http.StatusOK
	}
	n, err := s.ResponseWriter.Write(b)
	s.Bytes += int64(n)
	return n, err
}

func (s *StatusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Hijack supports the WebSocket upgrade (A06 realtime).
func (s *StatusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h, ok := s.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, errors.New("httpx: hijack not supported")
	}
	if s.Status == 0 {
		s.Status = http.StatusSwitchingProtocols
	}
	return h.Hijack()
}

func (s *StatusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// AccessLog logs one structured line per request (never headers or bodies).
func AccessLog(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			rec := &StatusRecorder{ResponseWriter: w}
			op := new(string)
			next.ServeHTTP(rec, r.WithContext(context.WithValue(r.Context(), opHolderKey{}, op)))
			if rec.Status == 0 {
				rec.Status = http.StatusOK
			}
			m := reqctx.MetaFrom(r.Context())
			level := slog.LevelInfo
			if rec.Status >= 500 && rec.Status != http.StatusNotImplemented {
				level = slog.LevelError
			} else if r.URL.Path == "/healthz" || r.URL.Path == "/readyz" {
				level = slog.LevelDebug
			}
			log.LogAttrs(r.Context(), level, "http",
				slog.String("method", r.Method), slog.String("path", r.URL.Path),
				slog.String("op", *op), slog.Int("status", rec.Status),
				slog.Int64("bytes", rec.Bytes), slog.Duration("dur", time.Since(start)), slog.String("ip", m.IP))
		})
	}
}

// Recover converts panics into 500 `internal` responses and logs the stack.
func Recover(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if p := recover(); p != nil {
					if p == http.ErrAbortHandler {
						panic(p)
					}
					log.ErrorContext(r.Context(), "panic", "panic", fmt.Sprint(p), "stack", string(debug.Stack()))
					WriteError(w, r, ErrInternal())
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
}

// APIContentSecurityPolicy is the policy of every API response (A10 S2): API documents are data, never active
// content, and are never framed. Handlers serving images (QR SVG) set their own, equally strict policy.
const APIContentSecurityPolicy = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

// HSTSValue is sent on every response when the deployment is HTTPS (config.HSTS).
const HSTSValue = "max-age=31536000; includeSubDomains"

// SecurityHeaders sets conservative headers on every API response.
func SecurityHeaders(next http.Handler) http.Handler { return SecurityHeadersWith(false)(next) }

// SecurityHeadersWith is SecurityHeaders plus Strict-Transport-Security when hsts is set.
func SecurityHeadersWith(hsts bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
			h.Set("X-Frame-Options", "DENY")
			h.Set("Content-Security-Policy", APIContentSecurityPolicy)
			if hsts {
				h.Set("Strict-Transport-Security", HSTSValue)
			}
			if h.Get("Cache-Control") == "" {
				h.Set("Cache-Control", "no-store")
			}
			next.ServeHTTP(w, r)
		})
	}
}

// CORS allows credentialed requests from the allowed origins only.
func CORS(allowed []string) func(http.Handler) http.Handler {
	allowHeaders := "Authorization, Content-Type, Idempotency-Key, X-Webster-CSRF, X-Request-Id, If-Match, If-None-Match, traceparent"
	expose := "X-Request-Id, Retry-After, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, ETag, Location, Idempotent-Replayed"
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" && OriginAllowed(origin, allowed) {
				h := w.Header()
				h.Set("Access-Control-Allow-Origin", origin)
				h.Set("Access-Control-Allow-Credentials", "true")
				h.Add("Vary", "Origin")
				h.Set("Access-Control-Expose-Headers", expose)
				if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
					h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
					h.Set("Access-Control-Allow-Headers", allowHeaders)
					h.Set("Access-Control-Max-Age", "600")
					w.WriteHeader(http.StatusNoContent)
					return
				}
			} else if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// OriginAllowed compares origins exactly (scheme://host[:port], no trailing slash).
func OriginAllowed(origin string, allowed []string) bool {
	return slices.Contains(allowed, strings.TrimRight(origin, "/"))
}

// IsUnsafe reports whether the method may change state.
func IsUnsafe(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	}
	return true
}
