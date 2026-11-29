// Package bus implements domain events (realtime.md Part B, ADR-0305): the transactional outbox, the relay to NATS
// JetStream with namespace-prefixed subjects and streams, durable pull consumers with retries and a DLQ, consumer
// de-duplication (Once) and core NATS fan-out subjects.
package bus

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"webster/server/internal/platform/db"
)

// Actor of an event (EV-9.3).
type Actor struct {
	UserID *string `json:"user_id"`
	Kind   string  `json:"kind"` // user|moderator|admin|system
}

// UserActor returns a user actor ("" → system).
func UserActor(userID string) Actor {
	if userID == "" {
		return SystemActor()
	}
	id := userID
	return Actor{UserID: &id, Kind: "user"}
}

// StaffActor returns a moderator/admin actor.
func StaffActor(userID, kind string) Actor {
	id := userID
	return Actor{UserID: &id, Kind: kind}
}

// SystemActor is the scheduler/system actor.
func SystemActor() Actor { return Actor{Kind: "system"} }

// Trace correlates an event with the request that caused it.
type Trace struct {
	RequestID   string `json:"request_id,omitempty"`
	Traceparent string `json:"traceparent,omitempty"`
}

// Event is the envelope of every JetStream message (realtime.md §9).
type Event struct {
	ID         string          `json:"id"`
	Type       string          `json:"type"` // logical subject without "webster."
	Version    int             `json:"version"`
	OccurredAt time.Time       `json:"occurred_at"`
	Actor      Actor           `json:"actor"`
	Data       json.RawMessage `json:"data"`
	Trace      Trace           `json:"trace"`

	// Subject is the logical subject ("webster." + Type); not serialised.
	Subject string `json:"-"`
	// Delivery is the 1-based delivery attempt (consumers only).
	Delivery uint64 `json:"-"`
}

// Decode unmarshals Data into v.
func (e Event) Decode(v any) error {
	if err := json.Unmarshal(e.Data, v); err != nil {
		return Permanent(fmt.Errorf("bus: decode %s %s: %w", e.Type, e.ID, err))
	}
	return nil
}

// Publisher is the module-facing interface (server-modules.md §2.1).
type Publisher interface {
	// Enqueue writes the event to event_outbox inside tx. The relay publishes it after commit.
	Enqueue(ctx context.Context, tx db.Querier, subject string, actor Actor, data any) (eventID string, err error)
	// PublishCore sends a non-persistent core NATS message (realtime fan-out, typing).
	PublishCore(ctx context.Context, subject string, body []byte) error
}

// Handler processes one event. nil = ack; Retry(err, d) = nak with delay; Permanent(err) = DLQ.
type Handler func(ctx context.Context, ev Event) error

// Consumer describes a durable pull consumer (realtime.md §10).
type Consumer struct {
	Durable    string   // "<module>-<purpose>"; the namespace prefix is added by the bus
	Stream     string   // "EVENTS" | "TELEMETRY"
	Subjects   []string // logical subjects (wildcards allowed)
	AckWait    time.Duration
	MaxDeliver int
	Handler    Handler
	// BackOff overrides the redelivery delays (default 1s, 5s, 30s, 2m).
	BackOff []time.Duration
	// Concurrency bounds in-flight messages of this consumer per instance (default 4).
	Concurrency int
}

type retryErr struct {
	err   error
	delay time.Duration
}

func (r *retryErr) Error() string { return r.err.Error() }
func (r *retryErr) Unwrap() error { return r.err }

type permanentErr struct{ err error }

func (p *permanentErr) Error() string { return p.err.Error() }
func (p *permanentErr) Unwrap() error { return p.err }

// Retry asks for redelivery after d (transient failure).
func Retry(err error, d time.Duration) error { return &retryErr{err: err, delay: d} }

// Permanent routes the message to the DLQ without further retries.
func Permanent(err error) error { return &permanentErr{err: err} }

// IsPermanent reports whether err was wrapped with Permanent.
func IsPermanent(err error) bool {
	var p *permanentErr
	return errors.As(err, &p)
}

// Once runs fn in tx only if (consumer, eventID) was not processed before (EV-12.2). Call it inside the transaction
// that performs the effect; the processed_events row commits with the effect.
func Once(ctx context.Context, tx db.Querier, consumer, eventID string, fn func() error) error {
	tag, err := tx.Exec(ctx, `INSERT INTO processed_events (consumer, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
		consumer, eventID)
	if err != nil {
		return fmt.Errorf("bus: once: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return nil
	}
	return fn()
}

type inProgressKey struct{}

// InProgress extends the ack deadline of the message being handled (long jobs, realtime.md §10 privacy-export).
func InProgress(ctx context.Context) {
	if f, ok := ctx.Value(inProgressKey{}).(func()); ok {
		f()
	}
}
