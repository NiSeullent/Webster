// Package audit writes and reads the append-only audit_logs table (data-model.md §9).
package audit

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"strconv"
	"time"

	"webster/server/internal/platform/cache"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/reqctx"
	"webster/server/internal/platform/types"
)

// Outcomes.
const (
	Success = "success"
	Denied  = "denied"
	Failure = "failure"
)

// Entry is one audit record. Metadata MUST NOT contain secrets, tokens, session ids, message bodies, form contents
// or payment data (D-9.3) — only ids, enum transitions and counts.
type Entry struct {
	ActorID    string // "" = system
	ActorKind  string // user|moderator|admin|system ("" → user when ActorID is set, else system)
	Action     string // dot.case
	TargetType string
	TargetID   string
	Outcome    string // success|denied|failure ("" → success)
	Metadata   map[string]any
}

// Logger records entries.
type Logger interface {
	// Record inserts into audit_logs (inside q when given, to commit with the action). Request id, IP and UA come from ctx.
	Record(ctx context.Context, q db.Querier, e Entry) error
}

// Filter narrows List.
type Filter struct {
	ActorID    string
	Action     string
	TargetType string
	TargetID   string
	From, To   *time.Time
}

// EntryRow is the OpenAPI AuditLogEntry.
type EntryRow struct {
	Seq        string         `json:"seq"`
	OccurredAt time.Time      `json:"occurred_at"`
	ActorID    *string        `json:"actor_id"`
	ActorKind  string         `json:"actor_kind"`
	Action     string         `json:"action"`
	TargetType *string        `json:"target_type"`
	TargetID   *string        `json:"target_id"`
	Outcome    string         `json:"outcome"`
	RequestID  *string        `json:"request_id"`
	IP         *string        `json:"ip"`
	UserAgent  *string        `json:"user_agent"`
	Metadata   map[string]any `json:"metadata"`
}

// Reader lists entries (admin read API).
type Reader interface {
	List(ctx context.Context, f Filter, p types.PageReq) (types.Page[EntryRow], error)
}

// Service implements Logger and Reader.
type Service struct {
	db    *db.DB
	cache *cache.Cache
}

// New returns the audit service. cache may be nil (sampling then disabled).
func New(d *db.DB, c *cache.Cache) *Service { return &Service{db: d, cache: c} }

// Record implements Logger.
func (s *Service) Record(ctx context.Context, q db.Querier, e Entry) error {
	if q == nil {
		q = s.db.Pool
	}
	kind := e.ActorKind
	if kind == "" {
		kind = "system"
		if e.ActorID != "" {
			kind = "user"
		}
	}
	outcome := e.Outcome
	if outcome == "" {
		outcome = Success
	}
	md := e.Metadata
	if md == nil {
		md = map[string]any{}
	}
	mdj, err := json.Marshal(md)
	if err != nil {
		return fmt.Errorf("audit: metadata: %w", err)
	}
	m := reqctx.MetaFrom(ctx)
	var ip any
	if p := net.ParseIP(m.IP); p != nil {
		ip = p.String()
	}
	_, err = q.Exec(ctx, `
		INSERT INTO audit_logs (actor_id, actor_kind, action, target_type, target_id, outcome, request_id, ip, user_agent, metadata)
		VALUES (NULLIF($1,''), $2, $3, NULLIF($4,''), NULLIF($5,''), $6, NULLIF($7,''), $8::inet, NULLIF($9,''), $10)`,
		e.ActorID, kind, e.Action, trunc(e.TargetType, 32), trunc(e.TargetID, 40), outcome, trunc(m.RequestID, 64), ip,
		trunc(m.UserAgent, 512), mdj)
	if err != nil {
		return fmt.Errorf("audit: insert %s: %w", e.Action, err)
	}
	return nil
}

// RecordSampled records e at most once per window for the given sampling key (D-9.2: policy.denied and aggregated
// login failures). It returns true when the entry was written.
func (s *Service) RecordSampled(ctx context.Context, key string, window time.Duration, e Entry) (bool, error) {
	if s.cache != nil {
		ok, err := s.cache.SetNX(ctx, s.cache.Key("audit", "sample", key), "1", window).Result()
		if err == nil && !ok {
			return false, nil
		}
	}
	return true, s.Record(ctx, nil, e)
}

type cursorKey struct {
	Seq int64 `json:"s"`
}

// List implements Reader (newest first; keyset on seq).
func (s *Service) List(ctx context.Context, f Filter, p types.PageReq) (types.Page[EntryRow], error) {
	var after int64
	if p.Cursor != "" {
		var c cursorKey
		if err := httpx.DecodeCursor("listAuditLogs", p.Cursor, &c); err != nil {
			return types.Page[EntryRow]{}, err
		}
		after = c.Seq
	}
	if p.Limit <= 0 {
		p.Limit = 20
	}
	rows, err := s.db.Pool.Query(ctx, `
		SELECT seq, occurred_at, actor_id, actor_kind, action, target_type, target_id, outcome, request_id,
		       host(ip), user_agent, metadata
		FROM audit_logs
		WHERE ($1 = 0 OR seq < $1)
		  AND ($2 = '' OR actor_id = $2)
		  AND ($3 = '' OR action = $3)
		  AND ($4 = '' OR target_type = $4)
		  AND ($5 = '' OR target_id = $5)
		  AND ($6::timestamptz IS NULL OR occurred_at >= $6)
		  AND ($7::timestamptz IS NULL OR occurred_at < $7)
		ORDER BY seq DESC LIMIT $8`,
		after, f.ActorID, f.Action, f.TargetType, f.TargetID, f.From, f.To, p.Limit+1)
	if err != nil {
		return types.Page[EntryRow]{}, err
	}
	defer rows.Close()
	var out []EntryRow
	var seqs []int64
	for rows.Next() {
		var r EntryRow
		var seq int64
		if err := rows.Scan(&seq, &r.OccurredAt, &r.ActorID, &r.ActorKind, &r.Action, &r.TargetType, &r.TargetID,
			&r.Outcome, &r.RequestID, &r.IP, &r.UserAgent, &r.Metadata); err != nil {
			return types.Page[EntryRow]{}, err
		}
		r.Seq = strconv.FormatInt(seq, 10)
		r.OccurredAt = r.OccurredAt.UTC()
		if r.Metadata == nil {
			r.Metadata = map[string]any{}
		}
		out = append(out, r)
		seqs = append(seqs, seq)
	}
	if err := rows.Err(); err != nil {
		return types.Page[EntryRow]{}, err
	}
	next := ""
	if len(out) > p.Limit {
		out = out[:p.Limit]
		next = httpx.EncodeCursor("listAuditLogs", cursorKey{Seq: seqs[p.Limit-1]})
	}
	return types.NewPage(out, next), nil
}

func trunc(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}
