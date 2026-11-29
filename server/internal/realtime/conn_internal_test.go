package realtime

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// TestSlowConsumerClose: ephemeral frames are dropped first (oldest first); a durable frame that still does not fit
// closes the socket with 4008 (RT-5.2). The writer is not started, so the queue only fills.
func TestSlowConsumerClose(t *testing.T) {
	cfg := DefaultConfig()
	cfg.QueueFrames = 3
	h := newHub(nil, cfg)
	accepted := make(chan *conn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		ctx, cancel := context.WithCancel(context.Background())
		c := &conn{h: h, ws: ws, ctx: ctx, cancel: cancel, signal: make(chan struct{}, 1), seenEph: map[string]time.Time{}}
		accepted <- c
		<-ctx.Done()
	}))
	defer srv.Close()
	client, _, err := websocket.Dial(context.Background(), "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseNow()
	c := <-accepted
	c.enqueue(frame{data: []byte(`{"type":"typing"}`), id: "eph_1"})
	c.enqueue(frame{data: []byte(`{"type":"message.created"}`), id: "evt_1", durable: true})
	c.enqueue(frame{data: []byte(`{"type":"message.created"}`), id: "evt_2", durable: true})
	// Full: an ephemeral frame is simply dropped.
	c.enqueue(frame{data: []byte(`{"type":"presence"}`), id: "eph_2"})
	if len(c.queue) != 3 || c.isClosed() {
		t.Fatalf("queue %d closed %v", len(c.queue), c.isClosed())
	}
	// Full: a durable frame evicts the oldest ephemeral one.
	c.enqueue(frame{data: []byte(`{"type":"message.created"}`), id: "evt_3", durable: true})
	if len(c.queue) != 3 || c.queue[0].id != "evt_1" || c.isClosed() {
		t.Fatalf("ephemeral not evicted first: %+v", c.queue)
	}
	// Full of durable frames: 4008.
	c.enqueue(frame{data: []byte(`{"type":"message.created"}`), id: "evt_4", durable: true})
	if !c.isClosed() {
		t.Fatal("slow consumer not closed")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, _, err = client.Read(ctx)
	if code := websocket.CloseStatus(err); code != CloseSlowConsumer {
		t.Fatalf("close code %d (%v), want 4008", code, err)
	}
}

func TestInboundRateLimit(t *testing.T) {
	cfg := DefaultConfig()
	cfg.RateBurst, cfg.RatePerSec, cfg.RejectLimit = 3, 0.001, 2
	c := &conn{h: newHub(nil, cfg), tokens: cfg.RateBurst, tokenAt: time.Now()}
	now := time.Now()
	for i := 0; i < 3; i++ {
		if ok, _ := c.allow(now); !ok {
			t.Fatal("burst rejected")
		}
	}
	ok, too := c.allow(now)
	if ok || too {
		t.Fatal("4th frame should be rejected without closing")
	}
	c.allow(now)
	if _, too := c.allow(now); !too {
		t.Fatal("reject limit should trigger 4029")
	}
}

func TestQuietEncoding(t *testing.T) {
	if got := tsOf(time.Date(2026, 11, 29, 9, 30, 0, 123456789, time.UTC)); got != "2026-11-29T09:30:00.123Z" {
		t.Fatal(got)
	}
	if !strings.HasPrefix(ephID(), "eph_") || len(ephID()) != 30 {
		t.Fatal(ephID())
	}
}
