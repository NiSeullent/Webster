package httpx

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strconv"
	"strings"
)

// DefaultBodyLimit is the JSON body limit (M-1.6).
const DefaultBodyLimit = 1 << 20

// JSON writes v as a JSON response with the given status.
func JSON(w http.ResponseWriter, status int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"code":"internal","message":"Something went wrong.","details":{}}}`))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.WriteHeader(status)
	_, _ = w.Write(b)
}

// NoContent writes 204.
func NoContent(w http.ResponseWriter) { w.WriteHeader(http.StatusNoContent) }

// Redirect writes a 302 to url (absolute).
func Redirect(w http.ResponseWriter, url string) {
	w.Header().Set("Location", url)
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusFound)
}

type errorBody struct {
	Error errorInner `json:"error"`
}
type errorInner struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details"`
}

type loggerKey struct{}

// WithLogger stores the request logger used by WriteError for unexpected errors.
func WithLogger(ctx context.Context, l *slog.Logger) context.Context {
	return context.WithValue(ctx, loggerKey{}, l)
}

// Logger returns the request logger (slog.Default outside a request).
func Logger(ctx context.Context) *slog.Logger {
	if l, ok := ctx.Value(loggerKey{}).(*slog.Logger); ok {
		return l
	}
	return slog.Default()
}

// WriteError renders err. Non-API errors become 500 `internal` and are logged with the request id; context
// cancellation by the client is not logged as an error.
func WriteError(w http.ResponseWriter, r *http.Request, err error) {
	e := AsError(err)
	if e == nil {
		if errors.Is(err, context.Canceled) && r.Context().Err() != nil {
			e = ErrUnavailable("Request cancelled.")
		} else {
			Logger(r.Context()).ErrorContext(r.Context(), "unhandled error", "err", err, "path", r.URL.Path)
			e = ErrInternal()
		}
	} else if e.Status >= 500 && e.Cause != nil {
		Logger(r.Context()).ErrorContext(r.Context(), "server error", "code", e.Code, "err", e.Cause)
	}
	for k, v := range e.Headers {
		w.Header().Set(k, v)
	}
	d := e.Details
	if d == nil {
		d = map[string]any{}
	}
	JSON(w, e.Status, errorBody{Error: errorInner{Code: e.Code, Message: e.Message, Details: d}})
}

// Decode strictly decodes a JSON request body into v: Content-Type must be application/json, unknown fields and
// trailing data are rejected (400 invalid_json), and bodies above the limit yield 413 payload_too_large.
func Decode(r *http.Request, v any) error {
	if ct := r.Header.Get("Content-Type"); ct != "" {
		mt, _, err := mime.ParseMediaType(ct)
		if err != nil || (mt != "application/json" && !strings.HasSuffix(mt, "+json")) {
			return ErrInvalidJSON("Content-Type must be application/json.")
		}
	} else {
		return ErrInvalidJSON("Content-Type must be application/json.")
	}
	body := http.MaxBytesReader(nil, r.Body, DefaultBodyLimit)
	data, err := io.ReadAll(body)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return ErrPayloadTooLarge("")
		}
		return ErrInvalidJSON("Could not read the request body.")
	}
	return DecodeBytes(data, v)
}

// DecodeBytes strictly decodes data into v (see Decode).
func DecodeBytes(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var se *json.SyntaxError
		var te *json.UnmarshalTypeError
		switch {
		case errors.Is(err, io.EOF):
			return ErrInvalidJSON("The request body is empty.")
		case errors.As(err, &se):
			return ErrInvalidJSON("Malformed JSON at offset " + strconv.FormatInt(se.Offset, 10) + ".")
		case errors.As(err, &te):
			p := "/" + strings.ReplaceAll(te.Field, ".", "/")
			return ErrInvalidField(p, "type", "Expected "+te.Type.String()+".")
		case strings.HasPrefix(err.Error(), "json: unknown field "):
			return ErrInvalidJSON("Unknown field " + strings.TrimPrefix(err.Error(), "json: unknown field ") + ".")
		}
		return ErrInvalidJSON("")
	}
	if dec.More() {
		return ErrInvalidJSON("Unexpected data after the JSON value.")
	}
	return nil
}

// Optional is a JSON field that distinguishes "absent" from "null" (PATCH semantics).
type Optional[T any] struct {
	Set   bool // present in the body
	Null  bool // present and null
	Value T
}

func (o *Optional[T]) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Null = true
		return nil
	}
	return json.Unmarshal(b, &o.Value)
}

// Ptr returns nil for absent/null and &Value otherwise.
func (o Optional[T]) Ptr() *T {
	if !o.Set || o.Null {
		return nil
	}
	v := o.Value
	return &v
}
