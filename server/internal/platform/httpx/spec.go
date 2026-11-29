package httpx

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"

	"github.com/getkin/kin-openapi/openapi3"
)

// Operation is one OpenAPI operation, keyed by operationId.
type Operation struct {
	ID     string
	Method string // GET, POST, …
	Path   string // template as in the contract, e.g. /v1/users/{userId}
	Tags   []string
	// RateClass is x-rate-limit-class, defaulting to read (GET) / write (other methods) (ADR-0300 §8).
	RateClass string
	// Security: AuthNone (`security: []`, public, credentials ignored for gating), AuthOptional (`{}` alternative),
	// otherwise a session is required.
	AuthNone       bool
	AuthOptional   bool
	PlatformAction string
	Multipart      bool // request body is multipart/form-data
	HasBody        bool

	kin      *openapi3.Operation
	pathItem *openapi3.PathItem
	match    *regexp.Regexp
	params   []string
}

// AuthRequired reports whether the operation needs a session.
func (o *Operation) AuthRequired() bool { return !o.AuthNone && !o.AuthOptional }

// Kin exposes the kin-openapi operation (validators).
func (o *Operation) Kin() (*openapi3.Operation, *openapi3.PathItem) { return o.kin, o.pathItem }

// Spec is the parsed contract.
type Spec struct {
	Doc *openapi3.T
	ops map[string]*Operation
	ids []string
}

var emailRe = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)

// LoadSpec parses the OpenAPI document. kin-openapi implements OpenAPI 3.0 with partial 3.1 support; the parts of
// 3.1 this contract uses (type arrays with "null", anyOf null) validate correctly. `const` is not enforced — handlers
// check confirmation flags themselves.
func LoadSpec(data []byte) (*Spec, error) {
	openapi3.DefineStringFormatValidator("email", openapi3.NewRegexpFormatValidator(emailRe.String()))
	l := openapi3.NewLoader()
	doc, err := l.LoadFromData(data)
	if err != nil {
		return nil, fmt.Errorf("openapi: %w", err)
	}
	s := &Spec{Doc: doc, ops: map[string]*Operation{}}
	for _, path := range doc.Paths.InMatchingOrder() {
		pi := doc.Paths.Value(path)
		for method, kop := range pi.Operations() {
			if kop.OperationID == "" {
				return nil, fmt.Errorf("openapi: %s %s has no operationId", method, path)
			}
			if _, dup := s.ops[kop.OperationID]; dup {
				return nil, fmt.Errorf("openapi: duplicate operationId %s", kop.OperationID)
			}
			op := &Operation{ID: kop.OperationID, Method: strings.ToUpper(method), Path: path, Tags: kop.Tags,
				kin: kop, pathItem: pi}
			op.RateClass, _ = kop.Extensions["x-rate-limit-class"].(string)
			if op.RateClass == "" {
				if op.Method == http.MethodGet {
					op.RateClass = "read"
				} else {
					op.RateClass = "write"
				}
			}
			op.PlatformAction, _ = kop.Extensions["x-platform-action"].(string)
			sec := kop.Security
			if sec == nil {
				sec = &doc.Security
			}
			if len(*sec) == 0 {
				op.AuthNone = true
			}
			for _, req := range *sec {
				if len(req) == 0 {
					op.AuthOptional = true
				}
			}
			if kop.RequestBody != nil && kop.RequestBody.Value != nil {
				op.HasBody = true
				if kop.RequestBody.Value.Content.Get("multipart/form-data") != nil {
					op.Multipart = true
				}
			}
			op.match, op.params = compileTemplate(path)
			s.ops[op.ID] = op
			s.ids = append(s.ids, op.ID)
		}
	}
	sort.Strings(s.ids)
	return s, nil
}

var tmplParam = regexp.MustCompile(`\{([A-Za-z0-9_]+)\}`)

func compileTemplate(path string) (*regexp.Regexp, []string) {
	var params []string
	re := "^"
	last := 0
	for _, loc := range tmplParam.FindAllStringSubmatchIndex(path, -1) {
		re += regexp.QuoteMeta(path[last:loc[0]]) + `([^/]+)`
		params = append(params, path[loc[2]:loc[3]])
		last = loc[1]
	}
	re += regexp.QuoteMeta(path[last:]) + "$"
	return regexp.MustCompile(re), params
}

// Operation returns the operation with the given id.
func (s *Spec) Operation(id string) (*Operation, bool) {
	op, ok := s.ops[id]
	return op, ok
}

// OperationIDs lists every operationId, sorted.
func (s *Spec) OperationIDs() []string { return append([]string(nil), s.ids...) }

// Match finds the operation for a method and escaped request path (used by tests and the 404 fallback).
// Static templates win over parameterised ones, as in the router.
func (s *Spec) Match(method, escapedPath string) (*Operation, map[string]string) {
	var best *Operation
	var bestParams map[string]string
	for _, id := range s.ids {
		op := s.ops[id]
		if op.Method != method {
			continue
		}
		m := op.match.FindStringSubmatch(escapedPath)
		if m == nil {
			continue
		}
		if best == nil || len(op.params) < len(best.params) {
			best = op
			bestParams = map[string]string{}
			for i, name := range op.params {
				v, err := url.PathUnescape(m[i+1])
				if err != nil {
					v = m[i+1]
				}
				bestParams[name] = v
			}
		}
	}
	return best, bestParams
}

type opKey struct{}

// WithOperation stores the matched operation in ctx.
func WithOperation(ctx context.Context, op *Operation) context.Context {
	return context.WithValue(ctx, opKey{}, op)
}

// CurrentOperation returns the matched operation (nil outside an API route).
func CurrentOperation(ctx context.Context) *Operation {
	op, _ := ctx.Value(opKey{}).(*Operation)
	return op
}

// OperationID returns the operationId of the current request ("" outside an API route).
func OperationID(ctx context.Context) string {
	if op := CurrentOperation(ctx); op != nil {
		return op.ID
	}
	return ""
}
