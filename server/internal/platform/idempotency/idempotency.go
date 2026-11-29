// Package idempotency stores Idempotency-Key replays for mutating requests (ADR-0300 §5, table idempotency_keys).
//
// Any unsafe operation accepts the header. The first request with a key runs normally; its response (status and
// JSON body, when the status is below 500) is stored for 24 h. A retry with the same key and identical request
// replays the stored response with `Idempotent-Replayed: true`; a different request with the same key yields
// 409 idempotency_conflict, as does a retry while the first request is still running.
package idempotency

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strconv"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/reqctx"
)

// Header is the request header name.
const Header = "Idempotency-Key"

var keyShape = regexp.MustCompile(`^[A-Za-z0-9_\-:.]{8,128}$`)

// Store persists replays in Postgres.
type Store struct {
	db *db.DB
}

// New returns a store.
func New(d *db.DB) *Store { return &Store{db: d} }

func errConflict(msg string) *httpx.Error {
	return httpx.NewError(http.StatusConflict, "idempotency_conflict", msg)
}

// Middleware implements the replay protocol for unsafe operations.
func (s *Store) Middleware() httpx.OpMiddleware {
	return func(op *httpx.Operation, opts httpx.OpOptions, next http.Handler) http.Handler {
		if !httpx.IsUnsafe(op.Method) || opts.NoIdempotency {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := r.Header.Get(Header)
			if key == "" {
				if opts.IdempotencyRequired {
					httpx.WriteError(w, r, httpx.ErrInvalidField("header.Idempotency-Key", "required",
						"Idempotency-Key is required for this operation."))
					return
				}
				next.ServeHTTP(w, r)
				return
			}
			if !keyShape.MatchString(key) {
				httpx.WriteError(w, r, httpx.ErrInvalidField("header.Idempotency-Key", "pattern",
					"Idempotency-Key must be 8–128 characters of [A-Za-z0-9_-:.]."))
				return
			}
			body, _ := io.ReadAll(r.Body)
			r.Body = io.NopCloser(bytes.NewReader(body))
			h := sha256.New()
			h.Write([]byte(r.Method + "\n" + r.URL.Path + "\n"))
			h.Write(body)
			reqHash := h.Sum(nil)
			scope := scopeOf(r)
			ctx := r.Context()

			tag, err := s.db.Pool.Exec(ctx, `
				INSERT INTO idempotency_keys (scope, key, method, path, request_hash)
				VALUES ($1,$2,$3,$4,$5) ON CONFLICT (scope, key) DO NOTHING`,
				scope, key, r.Method, truncate(r.URL.Path, 512), reqHash)
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			if tag.RowsAffected() == 0 {
				var (
					hash    []byte
					status  string
					code    *int
					body    *string
					expired bool
				)
				err := s.db.Pool.QueryRow(ctx, `
					SELECT request_hash, status, response_code, response_body::text, expires_at < now()
					FROM idempotency_keys WHERE scope=$1 AND key=$2`, scope, key).
					Scan(&hash, &status, &code, &body, &expired)
				var stored []byte
				if body != nil {
					// The response is stored as a JSON string (jsonb would reorder object keys); see below.
					var raw string
					if err := json.Unmarshal([]byte(*body), &raw); err == nil {
						stored = []byte(raw)
					} else {
						stored = []byte(*body)
					}
				}
				if err != nil && !db.IsNoRows(err) {
					httpx.WriteError(w, r, err)
					return
				}
				if db.IsNoRows(err) || expired {
					_, _ = s.db.Pool.Exec(ctx, `DELETE FROM idempotency_keys WHERE scope=$1 AND key=$2 AND expires_at < now()`, scope, key)
					httpx.WriteError(w, r, errConflict("The idempotency key expired concurrently; retry with a new key."))
					return
				}
				if !bytes.Equal(hash, reqHash) {
					httpx.WriteError(w, r, errConflict("This Idempotency-Key was used for a different request."))
					return
				}
				if status != "completed" || code == nil {
					httpx.WriteError(w, r, errConflict("A request with this Idempotency-Key is still being processed."))
					return
				}
				w.Header().Set("Idempotent-Replayed", "true")
				if len(stored) == 0 || string(stored) == "null" {
					w.WriteHeader(*code)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Content-Length", strconv.Itoa(len(stored)))
				w.WriteHeader(*code)
				_, _ = w.Write(stored)
				return
			}

			rec := &recorder{ResponseWriter: w}
			completed := false
			defer func() {
				if !completed {
					_, _ = s.db.Pool.Exec(ctx, `DELETE FROM idempotency_keys WHERE scope=$1 AND key=$2 AND status='in_progress'`, scope, key)
				}
			}()
			next.ServeHTTP(rec, r)
			st := rec.status
			if st == 0 {
				st = http.StatusOK
			}
			var stored any
			if rec.buf.Len() > 0 {
				if !json.Valid(rec.buf.Bytes()) {
					return // non-JSON response (redirect body, file): not replayable; row is deleted
				}
				// Keep the exact bytes: a jsonb string value round-trips unchanged, a jsonb object would not.
				// (pgx sends []byte to jsonb verbatim, so pass the quoted JSON string literal).
				quoted, _ := json.Marshal(rec.buf.String())
				stored = quoted
			}
			if st >= 500 {
				return
			}
			_, err = s.db.Pool.Exec(context.WithoutCancel(ctx), `
				UPDATE idempotency_keys SET status='completed', response_code=$3, response_body=$4
				WHERE scope=$1 AND key=$2`, scope, key, st, stored)
			completed = err == nil
		})
	}
}

func scopeOf(r *http.Request) string {
	v := reqctx.Viewer(r.Context())
	if v.UserID != "" {
		return v.UserID
	}
	sum := sha256.Sum256([]byte("anon:" + reqctx.MetaFrom(r.Context()).IP))
	return "anon:" + hex.EncodeToString(sum[:12])
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// recorder tees the response into a buffer.
type recorder struct {
	http.ResponseWriter
	status int
	buf    bytes.Buffer
}

func (r *recorder) WriteHeader(code int) {
	if r.status == 0 {
		r.status = code
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *recorder) Write(b []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	if r.buf.Len() < 1<<20 {
		r.buf.Write(b)
	}
	return r.ResponseWriter.Write(b)
}
