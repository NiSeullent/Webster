package httpx

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers"
	"github.com/go-chi/chi/v5"

	"webster/server/internal/platform/reqctx"
)

// OpOptions tune how the router wraps one operation.
type OpOptions struct {
	BodyLimit int64 // max request body (default 1 MiB; multipart uploads set their own)
	// SkipBodyValidation skips OpenAPI request-body validation (params are still validated). Multipart bodies are
	// never schema-validated.
	SkipBodyValidation bool
	// IdempotencyRequired makes the Idempotency-Key header mandatory (checkout, ADR-0300 §5).
	IdempotencyRequired bool
	// NoIdempotency disables replay storage (streaming or redirect responses).
	NoIdempotency bool
	// AllowSuspended lets suspended accounts call an unsafe operation (logout, deletion requests).
	AllowSuspended bool
	// AllowPendingDeletion lets an account in its deletion grace period call an unsafe operation (sign-in, logout,
	// sessions, data export, cancelling the deletion). Every other write is 403 account_pending_deletion.
	AllowPendingDeletion bool
	// NoRateLimit disables the class limiter (health, websocket upgrade handles its own limits).
	NoRateLimit bool
}

// OpOption mutates OpOptions.
type OpOption func(*OpOptions)

func WithBodyLimit(n int64) OpOption  { return func(o *OpOptions) { o.BodyLimit = n } }
func SkipBodyValidation() OpOption    { return func(o *OpOptions) { o.SkipBodyValidation = true } }
func RequireIdempotencyKey() OpOption { return func(o *OpOptions) { o.IdempotencyRequired = true } }
func WithoutIdempotency() OpOption    { return func(o *OpOptions) { o.NoIdempotency = true } }
func AllowSuspended() OpOption        { return func(o *OpOptions) { o.AllowSuspended = true } }
func AllowPendingDeletion() OpOption  { return func(o *OpOptions) { o.AllowPendingDeletion = true } }
func WithoutRateLimit() OpOption      { return func(o *OpOptions) { o.NoRateLimit = true } }

// OpMiddleware wraps an operation handler; it sees the operation and its options (rate limiting, idempotency).
type OpMiddleware func(op *Operation, opts OpOptions, next http.Handler) http.Handler

type route struct {
	h    http.Handler
	opts OpOptions
	by   string // registering module, for duplicate diagnostics
}

// Router registers handlers by operationId. Path, method, auth requirement, rate-limit class and validation come
// from the contract, so modules cannot drift from it, and every unregistered operation answers 501 not_implemented.
type Router struct {
	spec   *Spec
	mu     sync.Mutex
	routes map[string]*route
	mw     []OpMiddleware
	module string
}

// NewRouter returns an empty router over spec.
func NewRouter(spec *Spec) *Router {
	return &Router{spec: spec, routes: map[string]*route{}}
}

// Spec returns the contract.
func (r *Router) Spec() *Spec { return r.spec }

// Use appends per-operation middleware (applied after auth/validation, before the handler, in order).
func (r *Router) Use(mw OpMiddleware) { r.mw = append(r.mw, mw) }

// ForModule returns a view of the router that records name as the registering module.
func (r *Router) ForModule(name string) *Router {
	return &Router{spec: r.spec, routes: r.routes, mw: r.mw, module: name, mu: sync.Mutex{}}
}

// Handle registers h for operationId. It panics on unknown or duplicate operationIds (a programming error caught
// by the route-coverage test at startup).
func (r *Router) Handle(operationID string, h http.HandlerFunc, opts ...OpOption) {
	if _, ok := r.spec.ops[operationID]; !ok {
		panic(fmt.Sprintf("httpx: module %q registers unknown operationId %q (not in openapi.yaml)", r.module, operationID))
	}
	if prev, dup := r.routes[operationID]; dup {
		panic(fmt.Sprintf("httpx: operationId %q registered twice (modules %q and %q)", operationID, prev.by, r.module))
	}
	o := OpOptions{BodyLimit: DefaultBodyLimit}
	for _, f := range opts {
		f(&o)
	}
	r.routes[operationID] = &route{h: h, opts: o, by: r.module}
}

// Implemented lists the registered operationIds, sorted.
func (r *Router) Implemented() []string {
	out := make([]string, 0, len(r.routes))
	for id := range r.routes {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}

// Unimplemented lists contract operations without a handler, sorted.
func (r *Router) Unimplemented() []string {
	var out []string
	for _, id := range r.spec.ids {
		if _, ok := r.routes[id]; !ok {
			out = append(out, id)
		}
	}
	return out
}

// RegisteredBy returns the module that registered operationID ("" when unregistered).
func (r *Router) RegisteredBy(operationID string) string {
	if rt, ok := r.routes[operationID]; ok {
		return rt.by
	}
	return ""
}

// Mount installs every contract operation on mux.
func (r *Router) Mount(mux chi.Router) {
	for _, id := range r.spec.ids {
		op := r.spec.ops[id]
		rt, ok := r.routes[id]
		var h http.Handler
		if ok {
			h = r.wrap(op, rt)
		} else {
			opID := id
			h = http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				WriteError(w, req, ErrNotImplemented(opID))
			})
			h = withOp(op, h)
		}
		mux.Method(op.Method, op.Path, h)
	}
}

func withOp(op *Operation, h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if hold, ok := req.Context().Value(opHolderKey{}).(*string); ok {
			*hold = op.ID
		}
		ctx := WithOperation(req.Context(), op)
		m := reqctx.MetaFrom(ctx)
		m.OperationID = op.ID
		ctx = reqctx.WithMeta(ctx, m)
		h.ServeHTTP(w, req.WithContext(ctx))
	})
}

func (r *Router) wrap(op *Operation, rt *route) http.Handler {
	h := rt.h
	for i := len(r.mw) - 1; i >= 0; i-- {
		h = r.mw[i](op, rt.opts, h)
	}
	validated := r.validator(op, rt.opts, h)
	gate := http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if op.AuthRequired() && !RequireUser(w, req) {
			return
		}
		v := ViewerFrom(req)
		if v.Status == "suspended" && IsUnsafe(req.Method) && !rt.opts.AllowSuspended {
			WriteError(w, req, &Error{Status: http.StatusForbidden, Code: "account_suspended",
				Message: "Your account is suspended.", Details: map[string]any{}})
			return
		}
		if v.Status == "pending_deletion" && IsUnsafe(req.Method) && !rt.opts.AllowPendingDeletion {
			WriteError(w, req, &Error{Status: http.StatusForbidden, Code: "account_pending_deletion",
				Message: "Your account is scheduled for deletion. Cancel the deletion to make changes.", Details: map[string]any{}})
			return
		}
		validated.ServeHTTP(w, req)
	})
	return withOp(op, gate)
}

// validator enforces the body limit, JSON well-formedness and the OpenAPI request schema (params and body).
func (r *Router) validator(op *Operation, opts OpOptions, next http.Handler) http.Handler {
	kop, pi := op.Kin()
	kroute := &routers.Route{Spec: r.spec.Doc, Path: op.Path, PathItem: pi, Method: op.Method, Operation: kop}
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		limit := opts.BodyLimit
		if limit <= 0 {
			limit = DefaultBodyLimit
		}
		if req.ContentLength > limit {
			WriteError(w, req, ErrPayloadTooLarge(""))
			return
		}
		req.Body = http.MaxBytesReader(w, req.Body, limit)
		skipBody := op.Multipart || opts.SkipBodyValidation || !op.HasBody
		if !op.Multipart && op.HasBody {
			data, err := io.ReadAll(req.Body)
			if err != nil {
				var mbe *http.MaxBytesError
				if errors.As(err, &mbe) {
					WriteError(w, req, ErrPayloadTooLarge(""))
					return
				}
				WriteError(w, req, ErrInvalidJSON("Could not read the request body."))
				return
			}
			if len(data) > 0 || req.Header.Get("Content-Type") != "" {
				if err := checkJSONBody(req, data); err != nil {
					WriteError(w, req, err)
					return
				}
			}
			req.Body = io.NopCloser(bytes.NewReader(data))
			req.ContentLength = int64(len(data))
		}
		params := map[string]string{}
		if rc := chi.RouteContext(req.Context()); rc != nil {
			for i, k := range rc.URLParams.Keys {
				v := rc.URLParams.Values[i]
				if u, err := url.PathUnescape(v); err == nil {
					v = u
				}
				params[k] = v
			}
		}
		in := &openapi3filter.RequestValidationInput{Request: req, PathParams: params, Route: kroute,
			Options: &openapi3filter.Options{MultiError: true, ExcludeRequestBody: skipBody,
				SkipSettingDefaults: true, AuthenticationFunc: openapi3filter.NoopAuthenticationFunc,
				ExcludeRequestQueryParams: false}}
		var body []byte
		if !skipBody && req.Body != nil {
			body, _ = io.ReadAll(req.Body)
			req.Body = io.NopCloser(bytes.NewReader(body))
		}
		if err := openapi3filter.ValidateRequest(req.Context(), in); err != nil {
			WriteError(w, req, mapValidation(err))
			return
		}
		if body != nil {
			req.Body = io.NopCloser(bytes.NewReader(body))
		}
		next.ServeHTTP(w, req)
	})
}

func checkJSONBody(req *http.Request, data []byte) error {
	ct := req.Header.Get("Content-Type")
	mt, _, err := mime.ParseMediaType(ct)
	if ct == "" || err != nil || (mt != "application/json" && !strings.HasSuffix(mt, "+json")) {
		return ErrInvalidJSON("Content-Type must be application/json.")
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return ErrInvalidJSON("The request body is empty.")
	}
	var v any
	return DecodeBytes(data, &v)
}

// mapValidation converts kin-openapi errors into validation_failed issues; an unknown property is invalid_json
// (server-modules.md §4).
func mapValidation(err error) error {
	var issues []Issue
	unknown := ""
	var walk func(e error, base string)
	walk = func(e error, base string) {
		var me openapi3.MultiError
		if errors.As(e, &me) {
			for _, x := range me {
				walk(x, base)
			}
			return
		}
		var re *openapi3filter.RequestError
		if errors.As(e, &re) {
			b := base
			if re.Parameter != nil {
				b = re.Parameter.In + "." + re.Parameter.Name
			}
			if re.Err != nil {
				before := len(issues)
				walk(re.Err, b)
				if len(issues) > before || unknown != "" {
					return
				}
			}
			rule := "invalid"
			msg := re.Reason
			if msg == "" && re.Err != nil {
				msg = re.Err.Error()
			}
			if strings.Contains(msg, "required") {
				rule = "required"
			}
			if b == "" {
				b = "/"
			}
			issues = append(issues, Issue{Path: b, Rule: rule, Message: firstLine(msg)})
			return
		}
		var se *openapi3.SchemaError
		if errors.As(e, &se) {
			p := base
			if ptr := se.JSONPointer(); len(ptr) > 0 {
				if strings.Contains(base, ".") {
					p = base + "/" + strings.Join(ptr, "/")
				} else {
					p = base + "/" + strings.Join(ptr, "/")
				}
			}
			if p == "" {
				p = "/"
			}
			if se.SchemaField == "additionalProperties" ||
				(se.SchemaField == "properties" && strings.HasSuffix(se.Reason, "is unsupported")) {
				unknown = se.Reason
				return
			}
			issues = append(issues, Issue{Path: p, Rule: se.SchemaField, Message: firstLine(se.Reason)})
			return
		}
		var pe *openapi3filter.ParseError
		if errors.As(e, &pe) {
			p := base
			if p == "" {
				p = "/"
			}
			issues = append(issues, Issue{Path: p, Rule: "type", Message: firstLine(pe.Error())})
			return
		}
		p := base
		if p == "" {
			p = "/"
		}
		issues = append(issues, Issue{Path: p, Rule: "invalid", Message: firstLine(e.Error())})
	}
	walk(err, "")
	if unknown != "" {
		return ErrInvalidJSON("Unknown field: " + unknown)
	}
	return ErrValidation(issues...)
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s)
}

// PathParam returns the unescaped path parameter (ADR-0300 §6: file paths travel percent-encoded in one segment).
func PathParam(r *http.Request, name string) string {
	v := chi.URLParam(r, name)
	if u, err := url.PathUnescape(v); err == nil {
		return u
	}
	return v
}
