package bus_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"webster/server/internal/kernel"
	"webster/server/internal/platform/bus"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

// minimal app: platform only (no modules), so only the test's consumers run.
func start(t *testing.T) *testkit.Env {
	return testkit.Start(t, testkit.Options{Factories: []kernel.Factory{}})
}

func TestNamespacing(t *testing.T) {
	env := start(t)
	b := env.Deps.Bus
	ns := b.Namespace()
	if b.Wire("webster.site.published") != ns+".webster.site.published" || b.Logical(ns+".webster.x.y") != "webster.x.y" {
		t.Fatal("subject prefixing")
	}
	if b.StreamName("EVENTS") != strings.ToUpper(ns)+"_WEBSTER_EVENTS" || b.DurableName("feed-cache") != ns+"-feed-cache" {
		t.Fatal("stream/durable naming")
	}
	info, err := b.JetStream().Stream(context.Background(), b.StreamName("EVENTS"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := info.CachedInfo().Config
	if cfg.Duplicates != 2*time.Minute || cfg.MaxAge != 7*24*time.Hour {
		t.Fatalf("stream config: %+v", cfg)
	}
	for _, s := range cfg.Subjects {
		if !strings.HasPrefix(s, ns+".webster.") {
			t.Fatalf("unprefixed stream subject %s", s)
		}
	}
	if _, err := b.Enqueue(context.Background(), nil, "site.published", bus.SystemActor(), map[string]any{}); err == nil {
		t.Fatal("invalid subject accepted")
	}
}

func setupEffects(t *testing.T, env *testkit.Env) {
	env.Exec(`CREATE TABLE IF NOT EXISTS bus_test_effects (event_id text PRIMARY KEY, n int NOT NULL)`)
}

// effectHandler applies an idempotent effect with bus.Once inside a transaction.
func effectHandler(env *testkit.Env, durable string, failFirst *atomic.Int32) bus.Handler {
	return func(ctx context.Context, ev bus.Event) error {
		if failFirst != nil && failFirst.Add(-1) >= 0 {
			return bus.Retry(errors.New("transient"), 50*time.Millisecond)
		}
		return env.Deps.DB.Tx(ctx, func(tx pgx.Tx) error {
			return bus.Once(ctx, tx, durable, ev.ID, func() error {
				_, err := tx.Exec(ctx, `INSERT INTO bus_test_effects (event_id, n) VALUES ($1, 1)
					ON CONFLICT (event_id) DO UPDATE SET n = bus_test_effects.n + 1`, ev.ID)
				return err
			})
		})
	}
}

func run(t *testing.T, env *testkit.Env, cs ...bus.Consumer) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		_ = env.Deps.Bus.RunConsumers(ctx, cs)
		close(done)
	}()
	t.Cleanup(func() { cancel(); <-done })
}

func TestOutboxRelayExactlyOnceEffect(t *testing.T) {
	env := start(t)
	setupEffects(t, env)
	b := env.Deps.Bus
	ctx := context.Background()
	durable := "bustest-effects"
	run(t, env, bus.Consumer{Durable: durable, Subjects: []string{"webster.user.updated"}, Handler: effectHandler(env, durable, nil)})

	// 1. Enqueued in a committed transaction → published by the relay → effect applied once.
	var id string
	err := env.Deps.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		id, err = b.Enqueue(ctx, tx, "webster.user.updated", bus.UserActor("usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW"),
			map[string]any{"user_id": "usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW", "fields": []string{"bio"}})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	// 2. Enqueued in a rolled-back transaction → never published.
	rolled := ""
	_ = env.Deps.DB.Tx(ctx, func(tx pgx.Tx) error {
		rolled, _ = b.Enqueue(ctx, tx, "webster.user.updated", bus.SystemActor(), map[string]any{"user_id": "x"})
		return errors.New("rollback")
	})
	if n, err := b.RelayOnce(ctx); err != nil || n != 1 {
		t.Fatalf("relay published %d (%v), want 1", n, err)
	}
	env.Eventually(func() bool { return env.QueryInt(`SELECT count(*) FROM bus_test_effects WHERE event_id = $1`, id) == 1 },
		10*time.Second, "effect not applied")

	// 3. Relay crash after publish but before marking: the row is republished; JetStream's duplicate window drops it.
	env.Exec(`UPDATE event_outbox SET published_at = NULL WHERE event_id = $1`, id)
	if n, _ := b.RelayOnce(ctx); n != 1 {
		t.Fatal("republish")
	}
	// 4. A duplicate outside the dedupe window (no Nats-Msg-Id) is absorbed by bus.Once.
	var payload string
	_ = env.Deps.DB.Pool.QueryRow(ctx, `SELECT payload::text FROM event_outbox WHERE event_id = $1`, id).Scan(&payload)
	if err := b.Conn().Publish(b.Wire("webster.user.updated"), []byte(payload)); err != nil {
		t.Fatal(err)
	}
	if _, err := b.JetStream().Publish(ctx, b.Wire("webster.user.updated"), []byte(payload)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(500 * time.Millisecond)
	if n := env.QueryInt(`SELECT n FROM bus_test_effects WHERE event_id = $1`, id); n != 1 {
		t.Fatalf("effect applied %d times", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM processed_events WHERE consumer = $1 AND event_id = $2`, durable, id); n != 1 {
		t.Fatal("processed_events not recorded")
	}
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE event_id = $1`, rolled); n != 0 {
		t.Fatal("rolled-back event persisted")
	}
	// Envelope shape (realtime.md §9).
	var ev map[string]any
	_ = json.Unmarshal([]byte(payload), &ev)
	for _, k := range []string{"id", "type", "version", "occurred_at", "actor", "data", "trace"} {
		if _, ok := ev[k]; !ok {
			t.Fatalf("envelope lacks %s: %s", k, payload)
		}
	}
	if ev["type"] != "user.updated" {
		t.Fatalf("type: %v", ev["type"])
	}
}

func TestRelayWakesOnNotify(t *testing.T) {
	env := start(t)
	setupEffects(t, env)
	durable := "bustest-notify"
	run(t, env, bus.Consumer{Durable: durable, Subjects: []string{"webster.user.updated"}, Handler: effectHandler(env, durable, nil)})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = env.Deps.Bus.RunRelay(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	time.Sleep(200 * time.Millisecond)
	start := time.Now()
	id, err := env.Deps.Bus.Enqueue(context.Background(), nil, "webster.user.updated", bus.SystemActor(), map[string]any{"user_id": "u"})
	if err != nil {
		t.Fatal(err)
	}
	env.Eventually(func() bool { return env.QueryInt(`SELECT count(*) FROM bus_test_effects WHERE event_id = $1`, id) == 1 },
		5*time.Second, "event not delivered")
	t.Logf("enqueue → effect latency %v", time.Since(start))
}

func TestRetryThenSuccess(t *testing.T) {
	env := start(t)
	setupEffects(t, env)
	var fail atomic.Int32
	fail.Store(2)
	durable := "bustest-retry"
	run(t, env, bus.Consumer{Durable: durable, Subjects: []string{"webster.user.updated"}, MaxDeliver: 5,
		Handler: effectHandler(env, durable, &fail)})
	id, _ := env.Deps.Bus.Enqueue(context.Background(), nil, "webster.user.updated", bus.SystemActor(), map[string]any{"user_id": "u"})
	env.RelayOnce()
	env.Eventually(func() bool { return env.QueryInt(`SELECT count(*) FROM bus_test_effects WHERE event_id = $1`, id) == 1 },
		10*time.Second, "effect not applied after retries")
}

func dlqMessages(t *testing.T, env *testkit.Env, durable string) []jetstream.Msg {
	b := env.Deps.Bus
	ctx := context.Background()
	c, err := b.JetStream().CreateOrUpdateConsumer(ctx, b.StreamName("DLQ"), jetstream.ConsumerConfig{
		FilterSubject: b.Wire("webster.dlq." + durable), AckPolicy: jetstream.AckNonePolicy, DeliverPolicy: jetstream.DeliverAllPolicy})
	if err != nil {
		t.Fatal(err)
	}
	batch, err := c.FetchNoWait(10)
	if err != nil {
		t.Fatal(err)
	}
	var out []jetstream.Msg
	for m := range batch.Messages() {
		out = append(out, m)
	}
	return out
}

func TestDLQAfterMaxDeliverAndPermanent(t *testing.T) {
	env := start(t)
	var attempts, panics atomic.Int32
	run(t, env,
		bus.Consumer{Durable: "bustest-fails", Subjects: []string{"webster.user.updated"}, MaxDeliver: 3,
			BackOff: []time.Duration{50 * time.Millisecond}, Handler: func(context.Context, bus.Event) error {
				attempts.Add(1)
				return errors.New("always broken")
			}},
		bus.Consumer{Durable: "bustest-permanent", Subjects: []string{"webster.user.status_changed"},
			Handler: func(_ context.Context, ev bus.Event) error {
				var v struct{ N int }
				return ev.Decode(&v) // data is not an object of this shape → permanent
			}},
		bus.Consumer{Durable: "bustest-panic", Subjects: []string{"webster.user.handle_changed"}, MaxDeliver: 2,
			BackOff: []time.Duration{50 * time.Millisecond}, Handler: func(context.Context, bus.Event) error {
				panics.Add(1)
				panic("poison pill")
			}},
	)
	ctx := context.Background()
	b := env.Deps.Bus
	_, _ = b.Enqueue(ctx, nil, "webster.user.updated", bus.SystemActor(), map[string]any{"user_id": "u"})
	_, _ = b.Enqueue(ctx, nil, "webster.user.status_changed", bus.SystemActor(), []int{1, 2})
	_, _ = b.Enqueue(ctx, nil, "webster.user.handle_changed", bus.SystemActor(), map[string]any{})
	env.RelayOnce()
	env.Eventually(func() bool { return len(dlqMessages(t, env, "bustest-fails")) == 1 }, 10*time.Second, "no DLQ message after MaxDeliver")
	if attempts.Load() != 3 {
		t.Fatalf("attempts = %d, want MaxDeliver 3", attempts.Load())
	}
	m := dlqMessages(t, env, "bustest-fails")[0]
	if m.Headers().Get("Webster-Original-Subject") != "webster.user.updated" || !strings.Contains(m.Headers().Get("Webster-Error"), "always broken") {
		t.Fatalf("DLQ headers: %v", m.Headers())
	}
	env.Eventually(func() bool { return len(dlqMessages(t, env, "bustest-permanent")) == 1 }, 10*time.Second, "permanent error not in DLQ")
	env.Eventually(func() bool { return len(dlqMessages(t, env, "bustest-panic")) == 1 }, 10*time.Second, "panicking handler not in DLQ")
	if panics.Load() != 2 {
		t.Fatalf("panic deliveries = %d", panics.Load())
	}
}

func TestCoreFanout(t *testing.T) {
	env := start(t)
	b := env.Deps.Bus
	got := make(chan string, 1)
	unsub, err := b.SubscribeCore("webster.rt.user.*", func(subject string, data []byte) { got <- subject + "|" + string(data) })
	if err != nil {
		t.Fatal(err)
	}
	defer unsub()
	_ = b.Conn().Flush()
	if err := b.PublishCore(context.Background(), "webster.rt.user.usr_X", []byte(`{"type":"ping"}`)); err != nil {
		t.Fatal(err)
	}
	select {
	case s := <-got:
		if s != `webster.rt.user.usr_X|{"type":"ping"}` {
			t.Fatal(s)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("core message not received")
	}
	// Another namespace never sees it.
	other, err := nats.Connect("nats://localhost:4222")
	if err != nil {
		t.Skip("nats:", err)
	}
	defer other.Close()
	sub, _ := other.SubscribeSync("webster.rt.user.*")
	_ = b.PublishCore(context.Background(), "webster.rt.user.usr_Y", []byte("x"))
	if _, err := sub.NextMsg(300 * time.Millisecond); err == nil {
		t.Fatal("unprefixed subscriber received a namespaced message")
	}
}
