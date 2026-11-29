// Package httpx is the HTTP toolkit every handler uses (server-modules.md M-1.6): the error envelope, strict JSON,
// cursor pagination, request ids, logging, recovery, CORS, CSRF, auth context, rate limiting, idempotency and the
// operationId router that is generated from the OpenAPI contract.
package httpx

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
)

// Error is an API error rendered as {"error":{"code","message","details"}} (canonical codes, server-modules.md §4).
type Error struct {
	Status  int
	Code    string
	Message string
	Details map[string]any
	// Headers are added to the response (e.g. Retry-After).
	Headers map[string]string
	// Cause is logged, never rendered.
	Cause error
}

func (e *Error) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("%s (%d): %s: %v", e.Code, e.Status, e.Message, e.Cause)
	}
	return fmt.Sprintf("%s (%d): %s", e.Code, e.Status, e.Message)
}

func (e *Error) Unwrap() error { return e.Cause }

// WithDetail returns a copy of e with details[k] = v.
func (e *Error) WithDetail(k string, v any) *Error {
	c := *e
	c.Details = map[string]any{}
	for dk, dv := range e.Details {
		c.Details[dk] = dv
	}
	c.Details[k] = v
	return &c
}

// WithCause returns a copy of e that wraps cause (for logs).
func (e *Error) WithCause(cause error) *Error {
	c := *e
	c.Cause = cause
	return &c
}

// NewError builds an error with an explicit status, code and message.
func NewError(status int, code, message string) *Error {
	return &Error{Status: status, Code: code, Message: message}
}

// Issue is one validation problem (OpenAPI ValidationIssue).
type Issue struct {
	Path    string `json:"path"`
	Rule    string `json:"rule"`
	Message string `json:"message"`
}

// Canonical constructors. Messages are generic English; clients localise by code.
func ErrValidation(issues ...Issue) *Error {
	if issues == nil {
		issues = []Issue{}
	}
	return &Error{Status: http.StatusBadRequest, Code: "validation_failed", Message: "The request is invalid.",
		Details: map[string]any{"issues": issues}}
}

// ErrInvalidField is a single-issue validation error.
func ErrInvalidField(path, rule, message string) *Error {
	return ErrValidation(Issue{Path: path, Rule: rule, Message: message})
}

func ErrInvalidJSON(msg string) *Error {
	if msg == "" {
		msg = "The request body is not valid JSON."
	}
	return &Error{Status: http.StatusBadRequest, Code: "invalid_json", Message: msg}
}

func ErrInvalidCursor() *Error {
	return &Error{Status: http.StatusBadRequest, Code: "invalid_cursor", Message: "The cursor is invalid or expired."}
}

func ErrUnauthenticated() *Error {
	return &Error{Status: http.StatusUnauthorized, Code: "unauthenticated", Message: "Sign in to continue."}
}

func ErrSessionExpired() *Error {
	return &Error{Status: http.StatusUnauthorized, Code: "session_expired", Message: "Your session has expired. Sign in again."}
}

func ErrForbidden(msg string) *Error {
	if msg == "" {
		msg = "You are not allowed to do this."
	}
	return &Error{Status: http.StatusForbidden, Code: "forbidden", Message: msg}
}

func ErrPrivacyRestricted() *Error {
	return &Error{Status: http.StatusForbidden, Code: "privacy_restricted", Message: "The owner's privacy settings do not allow this."}
}

func ErrBlocked() *Error {
	return &Error{Status: http.StatusForbidden, Code: "blocked", Message: "You have blocked this user."}
}

func ErrCSRF() *Error {
	return &Error{Status: http.StatusForbidden, Code: "csrf_failed", Message: "Cross-site request rejected."}
}

func ErrNotFound() *Error {
	return &Error{Status: http.StatusNotFound, Code: "not_found", Message: "Not found."}
}

func ErrGone(msg string) *Error {
	return &Error{Status: http.StatusGone, Code: "gone", Message: msg}
}

func ErrConflict(msg string) *Error {
	if msg == "" {
		msg = "The request conflicts with the current state."
	}
	return &Error{Status: http.StatusConflict, Code: "conflict", Message: msg}
}

func ErrAlreadyExists(msg string) *Error {
	return &Error{Status: http.StatusConflict, Code: "already_exists", Message: msg}
}

func ErrPayloadTooLarge(msg string) *Error {
	if msg == "" {
		msg = "The request body is too large."
	}
	return &Error{Status: http.StatusRequestEntityTooLarge, Code: "payload_too_large", Message: msg}
}

func ErrUnprocessable(code, msg string) *Error {
	return &Error{Status: http.StatusUnprocessableEntity, Code: code, Message: msg}
}

func ErrRateLimited(retryAfterMs int64) *Error {
	secs := (retryAfterMs + 999) / 1000
	if secs < 1 {
		secs = 1
	}
	return &Error{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "Too many requests. Try again later.",
		Details: map[string]any{"retry_after_ms": retryAfterMs},
		Headers: map[string]string{"Retry-After": strconv.FormatInt(secs, 10)}}
}

func ErrUnavailable(msg string) *Error {
	if msg == "" {
		msg = "A dependency is temporarily unavailable. Retry shortly."
	}
	return &Error{Status: http.StatusServiceUnavailable, Code: "unavailable", Message: msg}
}

func ErrInternal() *Error {
	return &Error{Status: http.StatusInternalServerError, Code: "internal", Message: "Something went wrong."}
}

func ErrNotImplemented(operationID string) *Error {
	return &Error{Status: http.StatusNotImplemented, Code: "not_implemented",
		Message: "This operation is part of the API contract but is not implemented yet.",
		Details: map[string]any{"operation_id": operationID}}
}

// AsError extracts an *Error from err (nil when err is not an API error).
func AsError(err error) *Error {
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return nil
}

// IsCode reports whether err is an API error with the given code.
func IsCode(err error, code string) bool {
	e := AsError(err)
	return e != nil && e.Code == code
}
