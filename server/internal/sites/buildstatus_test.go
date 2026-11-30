package sites_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"webster/server/internal/testkit"
)

// TestStudioBuildStatus (A10): an asynchronous compile (wait=false → 202) reaches the owner's sockets as a
// `build.completed` frame (compile provides realtime.BuildRenderer), the sites-build-status consumer records it as
// StudioSite.last_build, and other users get neither. The synchronous publish path is unchanged.
func TestStudioBuildStatus(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, other := env.NewUser(), env.NewUser()
	id := create(t, owner, map[string]any{"kind": "page", "title": "Status"})["id"].(string)
	put(owner, id, "main.wview", pageSrc).Expect(http.StatusOK)
	if s := owner.Get("/v1/studio/sites/" + id).Expect(http.StatusOK).Map(); s["last_build"] != nil {
		t.Fatalf("last_build before any build: %v", s["last_build"])
	}

	ownerWS := dialWS(t, env, owner)
	otherWS := dialWS(t, env, other)
	ownerWS.waitType(t, "hello")
	otherWS.waitType(t, "hello")

	b := owner.Post("/v1/studio/sites/"+id+"/builds", map[string]any{"kind": "preview", "wait": false}).Map()
	buildID, _ := b["id"].(string)
	if buildID == "" {
		t.Fatalf("compileSite: %v", b)
	}
	f := ownerWS.wait(t, "build.completed", func(f wsFrame) bool {
		return f.Type == "build.completed" && f.Data["site_id"] == id
	})
	fb := f.Data["build"].(map[string]any)
	if fb["id"] != buildID || fb["status"] != "succeeded" || fb["kind"] != "preview" {
		t.Fatalf("build.completed frame: %+v", f)
	}
	env.Eventually(func() bool {
		lb, _ := owner.Get("/v1/studio/sites/" + id).Expect(http.StatusOK).Map()["last_build"].(map[string]any)
		return lb != nil && lb["build_id"] == buildID && lb["status"] == "succeeded" && lb["kind"] == "preview"
	}, 10*time.Second, "StudioSite.last_build")

	// A failing compile is recorded with its error count (and listed in listStudioSites).
	put(owner, id, "main.wview", strings.Replace(pageSrc, `Heading(level: 1)`, `Heading(level: "one")`, 1)).Expect(http.StatusOK)
	bad := owner.Post("/v1/studio/sites/"+id+"/builds", map[string]any{"kind": "preview"}).Expect(http.StatusOK).Map()
	if bad["status"] != "failed" {
		t.Fatalf("failing build: %v", bad)
	}
	ownerWS.wait(t, "failed build.completed", func(f wsFrame) bool {
		bb, _ := f.Data["build"].(map[string]any)
		return f.Type == "build.completed" && bb != nil && bb["id"] == bad["id"] && bb["status"] == "failed"
	})
	env.Eventually(func() bool {
		var page struct {
			Items []map[string]any `json:"items"`
		}
		owner.Get("/v1/studio/sites").Expect(http.StatusOK).JSON(&page)
		for _, s := range page.Items {
			if lb, _ := s["last_build"].(map[string]any); s["id"] == id && lb != nil {
				return lb["build_id"] == bad["id"] && lb["status"] == "failed" && lb["error_count"].(float64) >= 1
			}
		}
		return false
	}, 10*time.Second, "failed last_build in listStudioSites")

	for _, fr := range otherWS.all() {
		if fr.Type == "build.completed" {
			t.Fatalf("another user received a build frame: %+v", fr)
		}
	}
}

type wsFrame struct {
	Type string         `json:"type"`
	Data map[string]any `json:"data"`
}

type wsClient struct {
	frames chan wsFrame
	seen   []wsFrame
}

func dialWS(t *testing.T, env *testkit.Env, u *testkit.User) *wsClient {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(env.URL, "http")+"/v1/ws", &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + u.Token}}, Subprotocols: []string{"webster.v1"}})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = ws.CloseNow() })
	c := &wsClient{frames: make(chan wsFrame, 256)}
	go func() {
		for {
			_, data, err := ws.Read(context.Background())
			if err != nil {
				close(c.frames)
				return
			}
			var f wsFrame
			_ = json.Unmarshal(data, &f)
			c.frames <- f
		}
	}()
	return c
}

func (c *wsClient) drain() {
	for {
		select {
		case f, ok := <-c.frames:
			if !ok {
				return
			}
			c.seen = append(c.seen, f)
		default:
			return
		}
	}
}

func (c *wsClient) all() []wsFrame { c.drain(); return c.seen }

func (c *wsClient) wait(t *testing.T, what string, pred func(wsFrame) bool) wsFrame {
	t.Helper()
	deadline := time.Now().Add(testkit.Scaled(15 * time.Second))
	for time.Now().Before(deadline) {
		for _, f := range c.all() {
			if pred(f) {
				return f
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s; frames: %+v", what, c.seen)
	return wsFrame{}
}

func (c *wsClient) waitType(t *testing.T, typ string) wsFrame {
	t.Helper()
	return c.wait(t, typ, func(f wsFrame) bool { return f.Type == typ })
}
