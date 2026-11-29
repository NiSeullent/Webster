package httpx

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"webster/server/internal/platform/types"
)

// Cursors are opaque, signed and scoped to one endpoint: base64url(json{e,t,p}) "." base64url(hmac[:16]).
// A cursor older than 24 h, from another endpoint or with a bad signature yields 400 invalid_cursor
// (server-modules.md §4).

// CursorMaxAge is the lifetime of a cursor.
const CursorMaxAge = 24 * time.Hour

var cursorKey = []byte("webster-cursor-default-key")

// SetCursorKey installs the HMAC key (WEBSTER_SECRET_KEY). Called once at startup.
func SetCursorKey(k []byte) {
	if len(k) > 0 {
		cursorKey = append([]byte("cursor:"), k...)
	}
}

type cursorEnv struct {
	E string          `json:"e"`
	T int64           `json:"t"`
	P json.RawMessage `json:"p"`
}

// EncodeCursor signs payload for endpoint (use the operationId).
func EncodeCursor(endpoint string, payload any) string {
	p, _ := json.Marshal(payload)
	b, _ := json.Marshal(cursorEnv{E: endpoint, T: time.Now().Unix(), P: p})
	body := base64.RawURLEncoding.EncodeToString(b)
	m := hmac.New(sha256.New, cursorKey)
	m.Write([]byte(body))
	return body + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil)[:16])
}

// DecodeCursor verifies and decodes a cursor produced by EncodeCursor for the same endpoint.
func DecodeCursor(endpoint, cursor string, payload any) error {
	body, sig, ok := strings.Cut(cursor, ".")
	if !ok {
		return ErrInvalidCursor()
	}
	m := hmac.New(sha256.New, cursorKey)
	m.Write([]byte(body))
	want := m.Sum(nil)[:16]
	got, err := base64.RawURLEncoding.DecodeString(sig)
	if err != nil || !hmac.Equal(got, want) {
		return ErrInvalidCursor()
	}
	raw, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return ErrInvalidCursor()
	}
	var env cursorEnv
	if json.Unmarshal(raw, &env) != nil || env.E != endpoint {
		return ErrInvalidCursor()
	}
	if time.Since(time.Unix(env.T, 0)) > CursorMaxAge {
		return ErrInvalidCursor()
	}
	if json.Unmarshal(env.P, payload) != nil {
		return ErrInvalidCursor()
	}
	return nil
}

// PageParams reads ?cursor=&limit= (limit 1..100, default 20). The router has already validated the bounds against
// the contract; this is defensive.
func PageParams(r *http.Request) (types.PageReq, error) {
	q := r.URL.Query()
	p := types.PageReq{Cursor: q.Get("cursor"), Limit: 20}
	if s := q.Get("limit"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 || n > 100 {
			return p, ErrInvalidField("query.limit", "range", "limit must be between 1 and 100.")
		}
		p.Limit = n
	}
	if len(p.Cursor) > 512 {
		return p, ErrInvalidCursor()
	}
	return p, nil
}

// TimeKey is the common keyset cursor payload `(sort timestamp, id)`.
type TimeKey struct {
	T  time.Time `json:"t"`
	ID string    `json:"id"`
}
