package httpx

import (
	"context"
	"net/http"
	"net/url"
	"strings"

	"webster/server/internal/platform/reqctx"
	"webster/server/internal/platform/types"
)

// CookieName is the httpOnly session cookie (ADR-0304).
const CookieName = "wst"

// CSRFHeader must be "1" on cookie-authenticated unsafe requests (ADR-0304).
const CSRFHeader = "X-Webster-CSRF"

// Authenticator resolves a session token to a Viewer. Implemented by auth (consumer-side interface, M-1.3).
type Authenticator interface {
	Authenticate(ctx context.Context, token string) (types.Viewer, error)
}

type authErrKey struct{}

// ViewerFrom returns the request viewer (anonymous when unauthenticated).
func ViewerFrom(r *http.Request) types.Viewer { return reqctx.Viewer(r.Context()) }

// TokenFrom extracts the credential: the bearer token wins over the cookie (ADR-0304). On a WebSocket upgrade the
// subprotocol entry `bearer.<token>` is the second source, between the Authorization header and the cookie
// (realtime.md RT-1.3, for browsers that cannot set headers).
func TokenFrom(r *http.Request) (token, method string) {
	if h := r.Header.Get("Authorization"); h != "" {
		if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
			return strings.TrimSpace(h[7:]), "bearer"
		}
		return "", "bearer-malformed"
	}
	if tok, ok := SubprotocolBearer(r); ok {
		return tok, "bearer"
	}
	if c, err := r.Cookie(CookieName); err == nil && c.Value != "" {
		return c.Value, "cookie"
	}
	return "", ""
}

// SubprotocolBearer returns the token of a `bearer.<token>` Sec-WebSocket-Protocol entry on a WebSocket upgrade
// request (RT-1.3 #2). The entry is never echoed back nor logged.
func SubprotocolBearer(r *http.Request) (string, bool) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return "", false
	}
	for _, h := range r.Header.Values("Sec-WebSocket-Protocol") {
		for _, p := range strings.Split(h, ",") {
			p = strings.TrimSpace(p)
			if strings.HasPrefix(p, "bearer.") && len(p) > len("bearer.") {
				return p[len("bearer."):], true
			}
		}
	}
	return "", false
}

// CSRFDeniedFunc is called when a cookie-authenticated request fails the CSRF check (for sampled auditing).
type CSRFDeniedFunc func(ctx context.Context, v types.Viewer, reason string)

// Authenticate resolves the viewer for every request and enforces CSRF for cookie-authenticated unsafe requests:
// `X-Webster-CSRF: 1` plus an Origin (or Referer) in the allow-list, otherwise 403 csrf_failed.
// A missing or invalid credential leaves the viewer anonymous; RequireUser then reports the precise 401.
func Authenticate(a Authenticator, allowedOrigins []string, denied CSRFDeniedFunc) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx := r.Context()
			token, method := TokenFrom(r)
			var v types.Viewer
			switch {
			case method == "bearer-malformed":
				ctx = context.WithValue(ctx, authErrKey{}, ErrUnauthenticated())
			case token != "":
				av, err := a.Authenticate(ctx, token)
				if err != nil {
					if AsError(err) == nil {
						WriteError(w, r, err) // infrastructure failure, not a bad credential
						return
					}
					ctx = context.WithValue(ctx, authErrKey{}, err)
				} else {
					v = av
					v.AuthMethod = method
				}
			}
			if v.AuthMethod == "cookie" && IsUnsafe(r.Method) {
				if reason := csrfReject(r, allowedOrigins); reason != "" {
					if denied != nil {
						denied(reqctx.WithViewer(ctx, v), v, reason)
					}
					WriteError(w, r, ErrCSRF())
					return
				}
			}
			ctx = reqctx.WithViewer(ctx, v)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func csrfReject(r *http.Request, allowed []string) string {
	if r.Header.Get(CSRFHeader) != "1" {
		return "missing_header"
	}
	origin := r.Header.Get("Origin")
	if origin == "" || origin == "null" {
		ref := r.Header.Get("Referer")
		if ref == "" {
			return "missing_origin"
		}
		u, err := url.Parse(ref)
		if err != nil || u.Scheme == "" || u.Host == "" {
			return "bad_referer"
		}
		origin = u.Scheme + "://" + u.Host
	}
	if !OriginAllowed(origin, allowed) {
		return "foreign_origin"
	}
	return ""
}

// AuthError returns the credential error recorded by Authenticate (nil when no credential was sent).
func AuthError(ctx context.Context) error {
	err, _ := ctx.Value(authErrKey{}).(error)
	return err
}

// RequireUser rejects anonymous requests with 401 (`session_expired` for a revoked/expired token, otherwise
// `unauthenticated`).
func RequireUser(w http.ResponseWriter, r *http.Request) bool {
	if !ViewerFrom(r).Anonymous() {
		return true
	}
	if err := AuthError(r.Context()); err != nil {
		WriteError(w, r, err)
		return false
	}
	WriteError(w, r, ErrUnauthenticated())
	return false
}

// SessionCookie builds the `wst` cookie.
func SessionCookie(token string, maxAge int, secure bool, domain string) *http.Cookie {
	return &http.Cookie{Name: CookieName, Value: token, Path: "/", Domain: domain, MaxAge: maxAge,
		HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode}
}

// ClearSessionCookie expires the cookie.
func ClearSessionCookie(secure bool, domain string) *http.Cookie {
	return &http.Cookie{Name: CookieName, Value: "", Path: "/", Domain: domain, MaxAge: -1,
		HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode}
}
