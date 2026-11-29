package securitytest

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

// NotificationSubjects: a notification must not keep showing what its recipient may no longer see. A
// `site_published` notification carries the site title; after the site is made private or removed by moderation,
// listNotifications (and the realtime/unread paths built on the same renderer) must drop it (D-5.2/D-5.4: content
// that is not visible is absent from every list).
func init() { register("NotificationSubjects", testNotificationSubjects) }

func testNotificationSubjects(t *testing.T, w *World) {
	env := w.Env
	author := user(t, env.NewUser())
	fan := user(t, env.NewUser())
	fan.Put("/v1/users/"+author.ID+"/follow", nil).Expect(http.StatusOK)
	notes := func(u *testkit.User) string {
		return string(u.Get("/v1/notifications?limit=50").Expect(http.StatusOK).Body)
	}

	for _, change := range []string{"private", "removed"} {
		title := "Quasar " + change
		p := sitestest.PublishSample(t, env, author, "profile", sitestest.Options{Visibility: "followers", Kind: "page", Title: title})
		eventually(t, func() bool { return strings.Contains(notes(fan), p.SiteID) }, 30*time.Second, "site_published notification")
		switch change {
		case "private":
			author.Patch("/v1/studio/sites/"+p.SiteID, map[string]any{"visibility": "private"}).Expect(http.StatusOK)
		case "removed":
			w.moderate(t, "remove_content", "site", p.SiteID)
		}
		fan.Get("/v1/sites/"+p.SiteID).ExpectError(http.StatusNotFound, "not_found")
		eventually(t, func() bool { return !strings.Contains(notes(fan), p.SiteID) }, 10*time.Second,
			"notification about a %s site (title %q) still listed", change, title)
	}
}
