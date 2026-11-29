package bus

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/reqctx"
)

// Logical stream names; the wire name is "<NS>_WEBSTER_<name>".
const (
	StreamEvents    = "EVENTS"
	StreamTelemetry = "TELEMETRY"
	StreamDLQ       = "DLQ"
)

// eventDomains are the EVENTS stream subjects (realtime.md EV-8.2).
var eventDomains = []string{"user", "social", "site", "compile", "story", "engage", "notify", "dm", "guestbook",
	"share", "media", "search", "business", "marketplace", "moderation", "privacy"}

var subjectShape = regexp.MustCompile(`^webster\.[a-z_]+\.[a-z_.]+$`)

// Bus is the NATS/JetStream adapter plus the Postgres outbox.
type Bus struct {
	ns  string
	nc  *nats.Conn
	js  jetstream.JetStream
	db  *db.DB
	log *slog.Logger

	mu       sync.Mutex
	streams  map[string]jetstream.Stream
	advSubs  []*nats.Subscription
}

// Connect dials NATS and prepares JetStream. Streams are created by EnsureStreams.
func Connect(ctx context.Context, url, namespace string, d *db.DB, log *slog.Logger) (*Bus, error) {
	nc, err := nats.Connect(url, nats.Name("webster"), nats.MaxReconnects(-1), nats.ReconnectWait(time.Second),
		nats.Timeout(5*time.Second))
	if err != nil {
		return nil, fmt.Errorf("bus: connect: %w", err)
	}
	js, err := jetstream.New(nc)
	if err != nil {
		nc.Close()
		return nil, fmt.Errorf("bus: jetstream: %w", err)
	}
	return &Bus{ns: namespace, nc: nc, js: js, db: d, log: log, streams: map[string]jetstream.Stream{}}, nil
}

// Close drains the connection.
func (b *Bus) Close() {
	for _, s := range b.advSubs {
		_ = s.Unsubscribe()
	}
	if b.nc != nil {
		_ = b.nc.Drain()
	}
}

// Conn exposes the NATS connection (realtime hub subscriptions).
func (b *Bus) Conn() *nats.Conn { return b.nc }

// JetStream exposes the JetStream context.
func (b *Bus) JetStream() jetstream.JetStream { return b.js }

// Namespace returns WEBSTER_NAMESPACE.
func (b *Bus) Namespace() string { return b.ns }

// Wire maps a logical subject to the wire subject (`<ns>.webster.…`).
func (b *Bus) Wire(logical string) string {
	if b.ns == "" {
		return logical
	}
	return b.ns + "." + logical
}

// Logical strips the namespace prefix from a wire subject.
func (b *Bus) Logical(wire string) string {
	if b.ns == "" {
		return wire
	}
	return strings.TrimPrefix(wire, b.ns+".")
}

// StreamName returns the wire stream name for a logical stream ("EVENTS" → "A04_WEBSTER_EVENTS").
func (b *Bus) StreamName(logical string) string {
	if b.ns == "" {
		return "WEBSTER_" + logical
	}
	return strings.ToUpper(b.ns) + "_WEBSTER_" + logical
}

// DurableName returns the wire durable consumer name ("<ns>-<durable>").
func (b *Bus) DurableName(durable string) string {
	if b.ns == "" {
		return durable
	}
	return b.ns + "-" + durable
}

// EnsureStreams creates or updates the three streams idempotently (EV-8.3). Code never deletes a stream.
func (b *Bus) EnsureStreams(ctx context.Context) error {
	var evSubjects []string
	for _, d := range eventDomains {
		evSubjects = append(evSubjects, b.Wire("webster."+d+".>"))
	}
	cfgs := []jetstream.StreamConfig{
		{Name: b.StreamName(StreamEvents), Subjects: evSubjects, Retention: jetstream.LimitsPolicy,
			MaxAge: 7 * 24 * time.Hour, Storage: jetstream.FileStorage, Duplicates: 2 * time.Minute, Replicas: 1},
		{Name: b.StreamName(StreamTelemetry), Subjects: []string{b.Wire("webster.feed.>")}, Retention: jetstream.LimitsPolicy,
			MaxAge: 24 * time.Hour, Storage: jetstream.FileStorage, Duplicates: 2 * time.Minute, Replicas: 1},
		{Name: b.StreamName(StreamDLQ), Subjects: []string{b.Wire("webster.dlq.>")}, Retention: jetstream.LimitsPolicy,
			MaxAge: 30 * 24 * time.Hour, Storage: jetstream.FileStorage, Replicas: 1},
	}
	for _, c := range cfgs {
		s, err := b.js.CreateOrUpdateStream(ctx, c)
		if err != nil {
			return fmt.Errorf("bus: stream %s: %w", c.Name, err)
		}
		b.mu.Lock()
		b.streams[c.Name] = s
		b.mu.Unlock()
	}
	return nil
}

// DeleteStreams removes this namespace's streams. Only the test kit calls it.
func (b *Bus) DeleteStreams(ctx context.Context) {
	for _, n := range []string{StreamEvents, StreamTelemetry, StreamDLQ} {
		_ = b.js.DeleteStream(ctx, b.StreamName(n))
	}
}

// Healthy checks NATS connectivity and JetStream availability.
func (b *Bus) Healthy(ctx context.Context) error {
	if !b.nc.IsConnected() {
		return errors.New("nats not connected")
	}
	_, err := b.js.AccountInfo(ctx)
	return err
}

func (b *Bus) envelope(ctx context.Context, id, subject string, actor Actor, data any, at time.Time) ([]byte, error) {
	if !subjectShape.MatchString(subject) {
		return nil, fmt.Errorf("bus: invalid subject %q (want webster.<domain>.<event>)", subject)
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return nil, fmt.Errorf("bus: marshal %s: %w", subject, err)
	}
	if len(raw) > 64<<10 {
		return nil, fmt.Errorf("bus: event %s exceeds 64 KiB (EV-9.5)", subject)
	}
	m := reqctx.MetaFrom(ctx)
	if actor.Kind == "" {
		actor = SystemActor()
	}
	ev := Event{ID: id, Type: strings.TrimPrefix(subject, "webster."), Version: 1, OccurredAt: at.UTC(), Actor: actor,
		Data: raw, Trace: Trace{RequestID: m.RequestID, Traceparent: m.Traceparent}}
	return json.Marshal(ev)
}

// Enqueue implements Publisher.
func (b *Bus) Enqueue(ctx context.Context, tx db.Querier, subject string, actor Actor, data any) (string, error) {
	id := ids.New(ids.Event)
	_, err := b.EnqueueWithID(ctx, tx, id, subject, actor, data)
	return id, err
}

// EnqueueWithID enqueues an event with a caller-chosen (deterministic) id. inserted is false when the id already
// exists in the outbox (a racing scheduler published it already).
func (b *Bus) EnqueueWithID(ctx context.Context, tx db.Querier, eventID, subject string, actor Actor, data any) (bool, error) {
	if tx == nil {
		tx = b.db.Pool
	}
	body, err := b.envelope(ctx, eventID, subject, actor, data, time.Now())
	if err != nil {
		return false, err
	}
	tag, err := tx.Exec(ctx, `INSERT INTO event_outbox (event_id, subject, payload) VALUES ($1, $2, $3)
		ON CONFLICT (event_id) DO NOTHING`, eventID, subject, body)
	if err != nil {
		return false, fmt.Errorf("bus: enqueue %s: %w", subject, err)
	}
	return tag.RowsAffected() == 1, nil
}

// PublishCore implements Publisher.
func (b *Bus) PublishCore(_ context.Context, subject string, body []byte) error {
	return b.nc.Publish(b.Wire(subject), body)
}

// SubscribeCore subscribes to a logical core subject (wildcards allowed). fn receives the logical subject.
func (b *Bus) SubscribeCore(subject string, fn func(subject string, data []byte)) (func(), error) {
	sub, err := b.nc.Subscribe(b.Wire(subject), func(m *nats.Msg) { fn(b.Logical(m.Subject), m.Data) })
	if err != nil {
		return nil, err
	}
	return func() { _ = sub.Unsubscribe() }, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Outbox relay
// ---------------------------------------------------------------------------------------------------------------

const relayBatch = 200

// RelayOnce publishes one batch of pending outbox rows and marks them published. It returns the number published.
func (b *Bus) RelayOnce(ctx context.Context) (int, error) {
	n := 0
	err := b.db.Tx(ctx, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT seq, event_id, subject, payload::text FROM event_outbox
			WHERE published_at IS NULL ORDER BY seq LIMIT $1 FOR UPDATE SKIP LOCKED`, relayBatch)
		if err != nil {
			return err
		}
		type row struct {
			seq             int64
			id, subj, body  string
		}
		var batch []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.seq, &r.id, &r.subj, &r.body); err != nil {
				rows.Close()
				return err
			}
			batch = append(batch, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		var done []int64
		for _, r := range batch {
			msg := &nats.Msg{Subject: b.Wire(r.subj), Data: []byte(r.body), Header: nats.Header{}}
			msg.Header.Set("Webster-Event-Type", strings.TrimPrefix(r.subj, "webster."))
			pctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			_, perr := b.js.PublishMsg(pctx, msg, jetstream.WithMsgID(r.id))
			cancel()
			if perr != nil {
				if _, err := tx.Exec(ctx, `UPDATE event_outbox SET attempts = attempts + 1, last_error = $2 WHERE seq = $1`,
					r.seq, trunc(perr.Error(), 500)); err != nil {
					return err
				}
				b.log.WarnContext(ctx, "outbox publish failed", "event_id", r.id, "subject", r.subj, "err", perr)
				continue
			}
			done = append(done, r.seq)
		}
		if len(done) > 0 {
			if _, err := tx.Exec(ctx, `UPDATE event_outbox SET published_at = now(), attempts = attempts + 1
				WHERE seq = ANY($1)`, done); err != nil {
				return err
			}
		}
		n = len(done)
		return nil
	})
	return n, err
}

// RunRelay publishes the outbox until ctx is done. It wakes on NOTIFY webster_outbox (migration 0015) and polls
// every second as a safety net.
func (b *Bus) RunRelay(ctx context.Context) error {
	wake := make(chan struct{}, 1)
	go b.listen(ctx, wake)
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		n, err := b.RelayOnce(ctx)
		if err != nil && ctx.Err() == nil {
			b.log.ErrorContext(ctx, "outbox relay", "err", err)
		}
		if n == relayBatch {
			continue
		}
		select {
		case <-ctx.Done():
			return nil
		case <-wake:
		case <-t.C:
		}
	}
}

func (b *Bus) listen(ctx context.Context, wake chan<- struct{}) {
	for ctx.Err() == nil {
		conn, err := b.db.Pool.Acquire(ctx)
		if err != nil {
			sleep(ctx, time.Second)
			continue
		}
		if _, err := conn.Exec(ctx, "LISTEN webster_outbox"); err != nil {
			conn.Release()
			sleep(ctx, time.Second)
			continue
		}
		for ctx.Err() == nil {
			_, err := conn.Conn().WaitForNotification(ctx)
			if err != nil {
				break
			}
			select {
			case wake <- struct{}{}:
			default:
			}
		}
		if ctx.Err() != nil {
			// Unlisten best effort; the pool may reuse the connection.
			_, _ = conn.Exec(context.Background(), "UNLISTEN *")
			conn.Release()
			return
		}
		conn.Hijack().Close(context.Background()) //nolint:errcheck // a broken LISTEN connection is discarded
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Consumers
// ---------------------------------------------------------------------------------------------------------------

var defaultBackOff = []time.Duration{time.Second, 5 * time.Second, 30 * time.Second, 2 * time.Minute}

// RunConsumers starts every consumer and blocks until ctx is done.
func (b *Bus) RunConsumers(ctx context.Context, consumers []Consumer) error {
	var ccs []jetstream.ConsumeContext
	for _, c := range consumers {
		cc, err := b.startConsumer(ctx, c)
		if err != nil {
			for _, x := range ccs {
				x.Stop()
			}
			return err
		}
		ccs = append(ccs, cc)
	}
	<-ctx.Done()
	for _, x := range ccs {
		x.Stop()
	}
	return nil
}

func (c *Consumer) defaults() {
	if c.Stream == "" {
		c.Stream = StreamEvents
	}
	if c.AckWait == 0 {
		c.AckWait = 30 * time.Second
	}
	if c.MaxDeliver == 0 {
		c.MaxDeliver = 5
	}
	if c.BackOff == nil {
		c.BackOff = defaultBackOff
	}
	if len(c.BackOff) >= c.MaxDeliver {
		c.BackOff = c.BackOff[:c.MaxDeliver-1]
	}
	if c.Concurrency <= 0 {
		c.Concurrency = 4
	}
}

func (b *Bus) startConsumer(ctx context.Context, c Consumer) (jetstream.ConsumeContext, error) {
	c.defaults()
	if c.Handler == nil || c.Durable == "" || len(c.Subjects) == 0 {
		return nil, fmt.Errorf("bus: consumer %q is incomplete", c.Durable)
	}
	var wires []string
	for _, s := range c.Subjects {
		wires = append(wires, b.Wire(s))
	}
	streamName := b.StreamName(c.Stream)
	cfg := jetstream.ConsumerConfig{Durable: b.DurableName(c.Durable), FilterSubjects: wires,
		AckPolicy: jetstream.AckExplicitPolicy, AckWait: c.AckWait, MaxDeliver: c.MaxDeliver,
		MaxAckPending: 256, DeliverPolicy: jetstream.DeliverAllPolicy}
	// Handler failures are redelivered with NakWithDelay(BackOff[n]); the server-side BackOff option is not used
	// because JetStream also treats it as the per-delivery ack deadline.
	cons, err := b.js.CreateOrUpdateConsumer(ctx, streamName, cfg)
	if err != nil {
		return nil, fmt.Errorf("bus: consumer %s on %s: %w", cfg.Durable, streamName, err)
	}
	b.watchMaxDeliveries(streamName, cfg.Durable, c.Durable)
	sem := make(chan struct{}, c.Concurrency)
	cc, err := cons.Consume(func(msg jetstream.Msg) {
		sem <- struct{}{}
		go func() {
			defer func() { <-sem }()
			b.handle(ctx, c, msg)
		}()
	}, jetstream.PullMaxMessages(c.Concurrency*2))
	if err != nil {
		return nil, fmt.Errorf("bus: consume %s: %w", cfg.Durable, err)
	}
	return cc, nil
}

func (b *Bus) handle(ctx context.Context, c Consumer, msg jetstream.Msg) {
	md, _ := msg.Metadata()
	var delivered uint64 = 1
	if md != nil {
		delivered = md.NumDelivered
	}
	var ev Event
	if err := json.Unmarshal(msg.Data(), &ev); err != nil || ev.ID == "" {
		b.toDLQ(ctx, c.Durable, msg.Subject(), msg.Data(), fmt.Errorf("invalid envelope: %v", err))
		_ = msg.Term()
		return
	}
	ev.Subject = b.Logical(msg.Subject())
	ev.Delivery = delivered
	hctx, cancel := context.WithTimeout(ctx, c.AckWait)
	defer cancel()
	hctx = context.WithValue(hctx, inProgressKey{}, func() { _ = msg.InProgress() })
	hctx = reqctx.WithMeta(hctx, reqctx.Meta{RequestID: ev.Trace.RequestID, Traceparent: ev.Trace.Traceparent})
	err := b.safeCall(hctx, c.Handler, ev)
	if err == nil {
		_ = msg.Ack()
		return
	}
	if ctx.Err() != nil {
		_ = msg.Nak() // shutting down: let another instance take it
		return
	}
	log := b.log.With("consumer", c.Durable, "event_id", ev.ID, "subject", ev.Subject, "delivery", delivered)
	if IsPermanent(err) || int(delivered) >= c.MaxDeliver {
		log.ErrorContext(ctx, "event handler failed permanently; moving to DLQ", "err", err)
		b.toDLQ(ctx, c.Durable, msg.Subject(), msg.Data(), err)
		_ = msg.Term()
		return
	}
	delay := backoff(c.BackOff, delivered)
	var re *retryErr
	if errors.As(err, &re) && re.delay > 0 {
		delay = re.delay
	}
	log.WarnContext(ctx, "event handler failed; will retry", "err", err, "retry_in", delay)
	_ = msg.NakWithDelay(delay)
}

func backoff(bo []time.Duration, delivered uint64) time.Duration {
	if len(bo) == 0 {
		return time.Second
	}
	i := int(delivered) - 1
	if i >= len(bo) {
		i = len(bo) - 1
	}
	if i < 0 {
		i = 0
	}
	return bo[i]
}

func (b *Bus) safeCall(ctx context.Context, h Handler, ev Event) (err error) {
	defer func() {
		if p := recover(); p != nil {
			b.log.ErrorContext(ctx, "event handler panic", "event_id", ev.ID, "panic", fmt.Sprint(p), "stack", string(debug.Stack()))
			err = fmt.Errorf("panic: %v", p)
		}
	}()
	return h(ctx, ev)
}

func (b *Bus) toDLQ(ctx context.Context, durable, wireSubject string, data []byte, cause error) {
	msg := &nats.Msg{Subject: b.Wire("webster.dlq." + strings.ReplaceAll(durable, ".", "_")), Data: data, Header: nats.Header{}}
	msg.Header.Set("Webster-Error", trunc(fmt.Sprint(cause), 1000))
	msg.Header.Set("Webster-Original-Subject", b.Logical(wireSubject))
	msg.Header.Set("Webster-Consumer", durable)
	pctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if _, err := b.js.PublishMsg(pctx, msg); err != nil {
		b.log.ErrorContext(ctx, "dlq publish failed", "consumer", durable, "err", err)
	}
}

// watchMaxDeliveries copies messages whose deliveries were exhausted without a final handler verdict (for example
// the instance crashed during the last attempt) to the DLQ (EV-12.4).
func (b *Bus) watchMaxDeliveries(stream, wireDurable, durable string) {
	subj := "$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES." + stream + "." + wireDurable
	sub, err := b.nc.Subscribe(subj, func(m *nats.Msg) {
		var adv struct {
			StreamSeq uint64 `json:"stream_seq"`
		}
		if json.Unmarshal(m.Data, &adv) != nil || adv.StreamSeq == 0 {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		s, err := b.js.Stream(ctx, stream)
		if err != nil {
			return
		}
		raw, err := s.GetMsg(ctx, adv.StreamSeq)
		if err != nil {
			return
		}
		b.toDLQ(ctx, durable, raw.Subject, raw.Data, errors.New("max deliveries exceeded"))
	})
	if err == nil {
		b.mu.Lock()
		b.advSubs = append(b.advSubs, sub)
		b.mu.Unlock()
	}
}

func trunc(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func sleep(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}
