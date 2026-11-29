package sites_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"testing"

	_ "webster/server/internal/sites/sitestest" // registers the .wvb body decoder for contract validation
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

// outboxData returns the data of every outbox event with subject (in order).
func outboxData(t *testing.T, env *testkit.Env, subject string) []map[string]any {
	t.Helper()
	rows, err := env.Deps.DB.Pool.Query(context.Background(), `SELECT payload->'data' FROM event_outbox WHERE subject = $1 ORDER BY seq`, subject)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		out = append(out, m)
	}
	return out
}

func eventsFor(t *testing.T, env *testkit.Env, subject, siteID string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, d := range outboxData(t, env, subject) {
		if d["site_id"] == siteID {
			out = append(out, d)
		}
	}
	return out
}

func create(t *testing.T, u *testkit.User, body map[string]any) map[string]any {
	t.Helper()
	return u.Post("/v1/studio/sites", body).Expect(http.StatusCreated).Map()
}

func filePath(siteID, p string) string {
	return "/v1/studio/sites/" + siteID + "/files/" + url.PathEscape(p)
}

func put(u *testkit.User, siteID, p, content string) *testkit.Response {
	return u.Put(filePath(siteID, p), map[string]any{"content": content})
}

func save(t *testing.T, u *testkit.User, siteID string) string {
	t.Helper()
	return u.Post("/v1/studio/sites/"+siteID+"/versions", map[string]any{"message": "v"}).Expect(http.StatusCreated).Str("id")
}

func publish(u *testkit.User, siteID, versionID string) *testkit.Response {
	return u.Post("/v1/studio/sites/"+siteID+"/publish", map[string]any{"version_id": versionID, "confirm": true})
}

const pageSrc = `webster 1.0

import design Ocean from "@webster/design/themes/ocean"

site {
  title: "T"
  kind: page
  design: Ocean
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { "Hello" }
  }
}

page more "More" {
  Section { Text { "more" } }
}
`

const badSrc = `webster 1.0

site {
  title: "Bad"
  kind: page
}

page home "Home" {
  Section(fill: viewport) { Avatar(src: "https://e.com/a.png") }
}
`

func num(v any) int {
	f, _ := v.(float64)
	return int(f)
}
