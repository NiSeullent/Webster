package securitytest

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

// wsClient collects every frame of one /v1/ws socket.
type wsClient struct {
	ws     *websocket.Conn
	mu     sync.Mutex
	frames []string
}

func dialWS(t *testing.T, env *testkit.Env, u *testkit.User) *wsClient {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	url := "ws" + strings.TrimPrefix(env.URL, "http") + "/v1/ws"
	ws, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + u.Token}},
		Subprotocols: []string{"webster.v1"}})
	if err != nil {
		t.Fatalf("dial /v1/ws: %v", err)
	}
	ws.SetReadLimit(1 << 20)
	c := &wsClient{ws: ws}
	go func() {
		for {
			_, data, err := ws.Read(context.Background())
			if err != nil {
				return
			}
			c.mu.Lock()
			c.frames = append(c.frames, string(data))
			c.mu.Unlock()
		}
	}()
	t.Cleanup(func() { _ = ws.CloseNow() })
	c.wait(t, "hello", func(f string) bool { return strings.Contains(f, `"hello"`) })
	return c
}

func (c *wsClient) any(pred func(string) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, f := range c.frames {
		if pred(f) {
			return true
		}
	}
	return false
}

func (c *wsClient) wait(t *testing.T, what string, pred func(string) bool) {
	t.Helper()
	eventually(t, func() bool { return c.any(pred) }, 20*time.Second, "websocket frame %s", what)
}

func notificationAbout(siteID string) func(string) bool {
	return func(f string) bool {
		var fr struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal([]byte(f), &fr)
		return fr.Type == "notification.created" && strings.Contains(f, siteID)
	}
}

// testRealtimeAccessLoss: realtime fan-out follows access (RT-4.1). A follower connected to /v1/ws receives the
// site_published notification of a followers-only site; after unfollowing, after being blocked, or for a site the
// follower may not view (friends-only), no frame about the next site arrives.
func testRealtimeAccessLoss(t *testing.T, w *World) {
	env := w.Env
	o := user(t, env.NewUser())
	f, b, other := user(t, env.NewUser()), user(t, env.NewUser()), user(t, env.NewUser())
	for _, u := range []*testkit.User{f, b, other} {
		u.Put("/v1/users/"+o.ID+"/follow", nil).Expect(http.StatusOK)
	}
	cf, cb, co := dialWS(t, env, f), dialWS(t, env, b), dialWS(t, env, other)

	first := sitestest.PublishSample(t, env, o, "business", sitestest.Options{Visibility: "followers", Kind: "page", Title: "Hello fans"})
	for name, c := range map[string]*wsClient{"follower": cf, "to-be-blocked": cb, "other": co} {
		_ = name
		c.wait(t, "site_published of a followers site", notificationAbout(first.SiteID))
	}

	f.Delete("/v1/users/" + o.ID + "/follow").Expect(http.StatusOK)
	o.Put("/v1/blocks/"+b.ID, nil).Expect(http.StatusNoContent)
	second := sitestest.PublishSample(t, env, o, "business", sitestest.Options{Visibility: "followers", Kind: "page", Title: "Fans only"})
	third := sitestest.PublishSample(t, env, o, "business", sitestest.Options{Visibility: "friends", Kind: "page", Title: "Friends only"})
	// The remaining follower is the positive control: once its frame for `second` arrived, fan-out has run.
	co.wait(t, "site_published to the remaining follower", notificationAbout(second.SiteID))
	time.Sleep(time.Second)
	for name, c := range map[string]*wsClient{"unfollowed": cf, "blocked": cb} {
		if c.any(notificationAbout(second.SiteID)) {
			t.Errorf("%s user still received a realtime notification about the followers site", name)
		}
	}
	if co.any(notificationAbout(third.SiteID)) || cf.any(notificationAbout(third.SiteID)) {
		t.Error("a follower who is not a friend received a realtime notification about a friends-only site")
	}
}
