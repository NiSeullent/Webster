package realtime

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// Limits (realtime.md RT-1.6, §2, §3, RT-5.x). Tests shrink some of them through Config.
type Config struct {
	QueueFrames      int           // per-socket outbound queue (RT-5.2)
	QueueBytes       int           // per-socket outbound bytes (RT-5.2)
	MaxSubscriptions int           // per socket (§3)
	MaxFrameBytes    int           // client → server (§2)
	Heartbeat        time.Duration // server ping and hello.heartbeat_sec (RT-5.1)
	IdleTimeout      time.Duration // no frame received → 1001 (RT-5.1)
	TypingTTL        time.Duration // auto-expiry of typing start (§3)
	OfflineDelay     time.Duration // presence offline debounce (RT-7.1)
	SessionRecheck   time.Duration // re-authenticate the socket's session (4001 on expiry)
	RateBurst        float64       // inbound token bucket (RT-5.3)
	RatePerSec       float64
	RejectLimit      int // rejected frames per minute before 4029
	PerSession       int // sockets per session (RT-1.6)
	PerUser          int // sockets per user (RT-1.6)
	ReplayMax        int64
	ReplayAge        time.Duration
	WriteTimeout     time.Duration
}

// DefaultConfig is the normative configuration.
func DefaultConfig() Config {
	return Config{QueueFrames: 256, QueueBytes: 1 << 20, MaxSubscriptions: 20, MaxFrameBytes: 64 << 10,
		Heartbeat: 25 * time.Second, IdleTimeout: 60 * time.Second, TypingTTL: 6 * time.Second,
		OfflineDelay: 30 * time.Second, SessionRecheck: time.Minute, RateBurst: 20, RatePerSec: 10, RejectLimit: 100,
		PerSession: 5, PerUser: 10, ReplayMax: 1000, ReplayAge: 10 * time.Minute, WriteTimeout: 10 * time.Second}
}

// envelope is one frame (realtime.md §2).
type envelope struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	TS   string `json:"ts"`
	Data any    `json:"data"`
}

func tsOf(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

func encode(typ, id string, at time.Time, data any) []byte {
	if data == nil {
		data = map[string]any{}
	}
	b, _ := json.Marshal(envelope{Type: typ, ID: id, TS: tsOf(at), Data: data})
	return b
}

type frame struct {
	data    []byte
	id      string
	durable bool
	bypass  bool // hello and replay backlog: written while the gate is closed
}

// conn is one WebSocket.
type conn struct {
	h         *hub
	ws        *websocket.Conn
	id        string
	userID    string
	sessionID string
	token     string
	member    string // registry member in Valkey (<connect ms>|<session>|<conn>)
	ctx       context.Context
	cancel    context.CancelFunc

	mu      sync.Mutex
	queue   []frame
	qbytes  int
	signal  chan struct{}
	closed  bool
	gated   bool // replay backlog not flushed yet: live frames wait in pending (RT-6.4)
	pending []frame
	subs    map[string]map[string]bool // conversation → member ids
	seenEph map[string]time.Time

	lastRecv atomic.Int64
	tokens   float64
	tokenAt  time.Time
	rejects  []time.Time
	typing   map[string]bool // conversations where this socket's user is typing
}

func (c *conn) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

// enqueue applies the backpressure rules of RT-5.2: ephemeral frames are dropped first, oldest first; a durable
// frame that still does not fit closes the socket with 4008.
func (c *conn) enqueue(f frame) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	if c.gated && !f.bypass {
		if len(c.pending) >= c.h.cfg.QueueFrames*4 {
			c.mu.Unlock()
			c.close(CloseSlowConsumer, "slow consumer")
			return
		}
		c.pending = append(c.pending, f)
		c.mu.Unlock()
		return
	}
	if !f.durable && f.id != "" {
		if _, dup := c.seenEph[f.id]; dup {
			c.mu.Unlock()
			return
		}
		if len(c.seenEph) > 256 {
			for k, t := range c.seenEph {
				if time.Since(t) > time.Minute {
					delete(c.seenEph, k)
				}
			}
		}
		c.seenEph[f.id] = time.Now()
	}
	full := func() bool {
		return len(c.queue) >= c.h.cfg.QueueFrames || c.qbytes+len(f.data) > c.h.cfg.QueueBytes
	}
	for full() {
		i := -1
		for j, q := range c.queue {
			if !q.durable {
				i = j
				break
			}
		}
		if i < 0 {
			break
		}
		c.qbytes -= len(c.queue[i].data)
		c.queue = append(c.queue[:i], c.queue[i+1:]...)
	}
	if full() {
		c.mu.Unlock()
		if f.durable {
			c.close(CloseSlowConsumer, "slow consumer")
		}
		return
	}
	c.queue = append(c.queue, f)
	c.qbytes += len(f.data)
	c.mu.Unlock()
	select {
	case c.signal <- struct{}{}:
	default:
	}
}

// openGate flushes the frames received during the replay backlog, skipping those the backlog already carried.
func (c *conn) openGate(seen map[string]bool) {
	c.mu.Lock()
	pend := c.pending
	c.pending, c.gated = nil, false
	c.mu.Unlock()
	for _, f := range pend {
		if f.durable && seen[f.id] {
			continue
		}
		c.enqueue(f)
	}
}

func (c *conn) writer() {
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-c.signal:
		}
		for {
			c.mu.Lock()
			if len(c.queue) == 0 {
				c.mu.Unlock()
				break
			}
			f := c.queue[0]
			c.queue = c.queue[1:]
			c.qbytes -= len(f.data)
			c.mu.Unlock()
			wctx, cancel := context.WithTimeout(c.ctx, c.h.cfg.WriteTimeout)
			err := c.ws.Write(wctx, websocket.MessageText, f.data)
			cancel()
			if err != nil {
				c.close(CloseGoingAway, "write failed")
				return
			}
		}
	}
}

// send enqueues an ephemeral reply (ack, pong, error).
func (c *conn) send(typ string, data any) {
	c.enqueue(frame{data: encode(typ, ephID(), time.Now(), data)})
}

// close closes the socket once with code (the handshake runs in the background so callers never block).
func (c *conn) close(code int, reason string) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	c.mu.Unlock()
	go func() {
		// Let the writer flush what is already queued (e.g. the rate_limited errors before 4029), except for a
		// slow consumer whose queue is the problem.
		if code != CloseSlowConsumer {
			deadline := time.Now().Add(500 * time.Millisecond)
			for time.Now().Before(deadline) {
				c.mu.Lock()
				n := len(c.queue)
				c.mu.Unlock()
				if n == 0 {
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
		}
		_ = c.ws.Close(websocket.StatusCode(code), reason)
		c.cancel()
	}()
}

// allow consumes an inbound token (RT-5.3); false when the frame must be rejected.
func (c *conn) allow(now time.Time) (ok bool, tooMany bool) {
	cfg := c.h.cfg
	c.tokens += now.Sub(c.tokenAt).Seconds() * cfg.RatePerSec
	if c.tokens > cfg.RateBurst {
		c.tokens = cfg.RateBurst
	}
	c.tokenAt = now
	if c.tokens >= 1 {
		c.tokens--
		return true, false
	}
	cut := now.Add(-time.Minute)
	keep := c.rejects[:0]
	for _, t := range c.rejects {
		if t.After(cut) {
			keep = append(keep, t)
		}
	}
	c.rejects = append(keep, now)
	return false, len(c.rejects) > cfg.RejectLimit
}

func (c *conn) subscribed(convID string) (map[string]bool, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	m, ok := c.subs[convID]
	return m, ok
}
