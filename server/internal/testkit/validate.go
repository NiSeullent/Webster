package testkit

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"sync"

	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers"

	"webster/server/api"
	"webster/server/internal/platform/httpx"
)

var (
	specOnce sync.Once
	spec     *httpx.Spec
	specErr  error
)

// Spec returns the parsed contract (shared, read-only).
func Spec() (*httpx.Spec, error) {
	specOnce.Do(func() { spec, specErr = httpx.LoadSpec(api.OpenAPI) })
	return spec, specErr
}

// ValidateResponse checks a request/response pair against docs/api/openapi.yaml:
//   - the request must match a contract operation;
//   - a 2xx/3xx status must be declared by the operation and its body must match the declared schema;
//   - an error status (≥ 400) must carry a valid Error envelope (statuses produced by cross-cutting middleware,
//     such as 403 csrf_failed or 429, are accepted even when the operation does not list them);
//   - 501 not_implemented is accepted for unregistered operations.
//
// It returns the operationId (when matched) and the first violation found.
func ValidateResponse(req *http.Request, status int, header http.Header, body []byte) (string, error) {
	s, err := Spec()
	if err != nil {
		return "", err
	}
	path := req.URL.EscapedPath()
	op, params := s.Match(req.Method, path)
	if op == nil {
		if path == "/v1/openapi.yaml" {
			return "", nil
		}
		if status == http.StatusNotFound || status == http.StatusMethodNotAllowed {
			return "", validateErrorBody(body)
		}
		return "", fmt.Errorf("%s %s matches no contract operation", req.Method, path)
	}
	if status >= 400 {
		return op.ID, validateErrorBody(body)
	}
	kop, pi := op.Kin()
	in := &openapi3filter.RequestValidationInput{Request: req, PathParams: params,
		Route:   &routers.Route{Spec: s.Doc, Path: op.Path, PathItem: pi, Method: op.Method, Operation: kop},
		Options: &openapi3filter.Options{AuthenticationFunc: openapi3filter.NoopAuthenticationFunc}}
	rin := &openapi3filter.ResponseValidationInput{RequestValidationInput: in, Status: status, Header: header,
		Body:    io.NopCloser(bytes.NewReader(body)),
		Options: &openapi3filter.Options{IncludeResponseStatus: true, MultiError: true}}
	if err := openapi3filter.ValidateResponse(context.Background(), rin); err != nil {
		return op.ID, fmt.Errorf("%s (%s %s → %d): %w", op.ID, req.Method, path, status, err)
	}
	return op.ID, nil
}

func validateErrorBody(body []byte) error {
	s, err := Spec()
	if err != nil {
		return err
	}
	var v any
	if err := jsonUnmarshal(body, &v); err != nil {
		return fmt.Errorf("error body is not JSON: %v (%q)", err, truncate(body, 200))
	}
	sch := s.Doc.Components.Schemas["Error"].Value
	if err := sch.VisitJSON(v); err != nil {
		// not_implemented is a valid code (contract change in ADR-0500); other violations are real.
		return fmt.Errorf("error envelope does not match the Error schema: %w (%s)", err, truncate(body, 300))
	}
	return nil
}

func truncate(b []byte, n int) string {
	if len(b) > n {
		return string(b[:n]) + "…(" + strconv.Itoa(len(b)) + " bytes)"
	}
	return string(b)
}
