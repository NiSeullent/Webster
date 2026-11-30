// Package securitytest is the cross-account authorization matrix of Stage C (backlog item 20, A10/S1, ADR-0821):
// one real server (testkit: real Postgres, Valkey, NATS, S3, Meilisearch, the sandboxed compiler) with a fixed cast of
// actors and resources in every visibility, and suites that call every contract operation as each actor.
package securitytest

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

// World is the shared fixture. Owner ("O") owns every resource; the other actors are named after their relation
// to O (data-model.md §5.1).
type World struct {
	Env *testkit.Env

	Owner, Follower, Friend, Stranger, BlockedByOwner, Blocker, Muter *testkit.User
	Suspended, Admin, Moderator                                       *testkit.User
	Anon                                                              *testkit.Client

	// Sites by visibility/state (published unless noted).
	Sites map[string]sitestest.Published // public followers friends private unlisted removed deleted
	Draft string                         // created, never published

	StoryActive, StoryExpired, StoryFriends string // story ids
	StorySiteActive                         string

	CommentOnFollowers string // by Friend on the followers site
	CommentOnPublic    string // by Friend on the public site

	Guestbook        string // O's user guestbook
	EntryPrivate     string // private entry by Friend
	EntryPending     string // pending entry (approval moderation) by Follower — set after switching moderation
	EntryPublic      string // public approved entry by Follower
	CollectionPriv   string
	CollectionPublic string
	AssetPrivate     string
	Conversation     string // direct O ↔ Friend
	Message          string // by Friend in Conversation
	FriendRequest    string // O → Stranger2 (pending)
	ShareCodePrivate string // O's short link to the private site
	Export           string // O's data export
	Notification     string // O's notification
	Report           string // O's report
	Action           string // moderation action (remove the removed site)
	Device           string // O's push device

	lastBody      string            // sweep: JSON of the last request body
	paramOverride map[string]string // sweep: path parameters replacing pathParams() (existence-oracle suite)

	// Commerce: O's business; Friend is the buyer.
	Business, ProductActive, ProductDraft, Service   string
	Order, Payment, Booking, Inquiry, Cart, CartItem string

	// Marketplace (A10/S1 round 2): O's template listing, acquired and reviewed by Friend, then hidden by moderation;
	// O's draft listing. A closed business of another seller (Closer) with an active product.
	ListingHidden, ListingDraft, Acquisition, Review string
	Closer                                           *testkit.User
	ClosedBusiness, ClosedProduct                    string
}

// TestMatrix builds the world once (publishing runs the real compiler, so the cast is shared) and runs every suite as
// a sub-test: go test -run 'TestMatrix/<Suite>'.
func TestMatrix(t *testing.T) {
	w := build(t)
	for _, s := range suites {
		t.Run(s.name, func(t *testing.T) { s.fn(t, w.forTest(t)) })
	}
}

// forTest returns a view of the world whose clients report on t (sub-test failures stay in the sub-test).
func (w *World) forTest(t *testing.T) *World {
	n := *w
	for _, p := range []**testkit.User{&n.Owner, &n.Follower, &n.Friend, &n.Stranger, &n.BlockedByOwner, &n.Blocker,
		&n.Muter, &n.Suspended, &n.Admin, &n.Moderator} {
		u := **p
		u.Client = u.Client.ForTest(t)
		*p = &u
	}
	n.Anon = w.Anon.ForTest(t)
	return &n
}

// eventually polls cond and fails t (not the env's test) on timeout.
func eventually(t *testing.T, cond func() bool, timeout time.Duration, msg string, args ...any) {
	t.Helper()
	deadline := time.Now().Add(testkit.Scaled(timeout))
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("timed out: "+msg, args...)
}

// user rebinds a user created inside a suite to the suite's test.
func user(t *testing.T, u *testkit.User) *testkit.User {
	n := *u
	n.Client = u.Client.ForTest(t)
	return &n
}

type suite struct {
	name string
	fn   func(t *testing.T, w *World)
}

// suites are registered by the suite files (init order is file order; each suite is independent of the others).
var suites []suite

func register(name string, fn func(t *testing.T, w *World)) { suites = append(suites, suite{name, fn}) }

func build(t *testing.T) *World {
	t.Helper()
	env := testkit.Start(t, testkit.Options{Workers: true})
	w := &World{Env: env, Sites: map[string]sitestest.Published{}, Anon: env.Client()}
	w.Owner = env.NewUser()
	w.Follower = env.NewUser()
	w.Friend = env.NewUser()
	w.Stranger = env.NewUser()
	w.BlockedByOwner = env.NewUser()
	w.Blocker = env.NewUser()
	w.Muter = env.NewUser()
	w.Suspended = env.NewUser()
	w.Admin = env.Admin()
	w.Moderator = env.Moderator()
	o := w.Owner

	// Relations.
	w.Follower.Put("/v1/users/"+o.ID+"/follow", nil).Expect(http.StatusOK)
	w.Muter.Put("/v1/users/"+o.ID+"/follow", nil).Expect(http.StatusOK)
	w.Muter.Put("/v1/mutes/"+o.ID, map[string]any{"mute_sites": true, "mute_stories": true}).Expect(http.StatusOK)
	befriend(t, o, w.Friend)
	o.Put("/v1/blocks/"+w.BlockedByOwner.ID, nil).Expect(http.StatusNoContent)
	w.Blocker.Put("/v1/blocks/"+o.ID, nil).Expect(http.StatusNoContent)

	// Sites.
	for _, vis := range []string{"public", "followers", "friends", "private", "unlisted"} {
		w.Sites[vis] = sitestest.PublishSample(t, env, o, "business", sitestest.Options{Visibility: vis,
			Title: "Secret " + vis, Kind: "page"})
	}
	w.Sites["removed"] = sitestest.PublishSample(t, env, o, "profile", sitestest.Options{Visibility: "public", Kind: "page", Title: "Removed"})
	w.Sites["deleted"] = sitestest.PublishSample(t, env, o, "profile", sitestest.Options{Visibility: "public", Kind: "page", Title: "Deleted"})
	w.Draft = sitestest.CreateSite(t, o, sitestest.Sample("profile"), sitestest.Options{Visibility: "public", Kind: "page", Title: "Draft"})
	o.Delete("/v1/studio/sites/" + w.Sites["deleted"].SiteID).Expect(http.StatusNoContent)
	act := w.Moderator.Post("/v1/admin/actions", map[string]any{"action": "remove_content", "target_type": "site",
		"target_id": w.Sites["removed"].SiteID, "reason": "test"}).Expect(http.StatusCreated).Map()
	w.Action = act["id"].(string)
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM sites WHERE id = $1 AND removed_at IS NOT NULL`, w.Sites["removed"].SiteID) == 1
	}, 20*time.Second, "removed site")

	// Stories: active public, active friends-only, expired public.
	w.StoryActive, w.StorySiteActive = postStory(t, o, "public")
	w.StoryFriends, _ = postStory(t, o, "friends")
	w.StoryExpired, _ = postStory(t, o, "public")
	env.Exec(`UPDATE stories SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = $1`, w.StoryExpired)

	// Engagement.
	w.CommentOnFollowers = w.Friend.Post("/v1/comments", map[string]any{"target_type": "site",
		"target_id": w.Sites["followers"].SiteID, "body": "secret comment"}).Expect(http.StatusCreated).Str("id")
	w.CommentOnPublic = w.Friend.Post("/v1/comments", map[string]any{"target_type": "site",
		"target_id": w.Sites["public"].SiteID, "body": "public comment"}).Expect(http.StatusCreated).Str("id")
	w.Friend.Post("/v1/reactions", map[string]any{"target_type": "site", "target_id": w.Sites["friends"].SiteID, "kind": "like"}).Expect(http.StatusOK)
	w.CollectionPriv = o.Post("/v1/collections", map[string]any{"title": "Secret list", "visibility": "private"}).Expect(http.StatusCreated).Str("id")
	w.CollectionPublic = o.Post("/v1/collections", map[string]any{"title": "Public list", "visibility": "public"}).Expect(http.StatusCreated).Str("id")
	o.Post("/v1/collections/"+w.CollectionPriv+"/items", map[string]any{"target_type": "site", "target_id": w.Sites["private"].SiteID}).Expect(http.StatusCreated)
	o.Put("/v1/bookmarks/site/"+w.Sites["private"].SiteID, nil).Expect(http.StatusOK)

	// Guestbook: private entry by Friend, public entry by Follower.
	w.Guestbook = w.Anon.Get("/v1/users/" + o.ID + "/guestbook").Expect(http.StatusOK).Str("id")
	w.EntryPrivate = w.Friend.Post("/v1/guestbooks/"+w.Guestbook+"/entries", map[string]any{"body": "for your eyes only",
		"visibility": "private"}).Expect(http.StatusCreated).Str("id")
	w.EntryPublic = w.Follower.Post("/v1/guestbooks/"+w.Guestbook+"/entries", map[string]any{"body": "hello world"}).
		Expect(http.StatusCreated).Str("id")
	o.Patch("/v1/guestbooks/"+w.Guestbook, map[string]any{"moderation": "approval"}).Expect(http.StatusOK)
	w.EntryPending = w.Follower.Post("/v1/guestbooks/"+w.Guestbook+"/entries", map[string]any{"body": "awaiting approval"}).
		Expect(http.StatusCreated).Str("id")

	// Media.
	w.AssetPrivate = o.Upload("/v1/media", map[string]string{"purpose": "message"}, "p.png", pngBytes()).
		Expect(http.StatusCreated).Str("id")

	// DM between O and Friend.
	conv := w.Friend.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{o.ID},
		"message": map[string]any{"client_id": "sec-0001", "kind": "text", "body": "our secret"}}).Map()
	w.Conversation = conv["id"].(string)
	msgs := w.Friend.Get("/v1/conversations/" + w.Conversation + "/messages").Expect(http.StatusOK).Map()["items"].([]any)
	w.Message = msgs[0].(map[string]any)["id"].(string)

	// Social requests and share links.
	other := env.NewUser()
	fr := o.Post("/v1/friend-requests", map[string]any{"user_id": other.ID}).Expect(http.StatusCreated).Map()
	w.FriendRequest = fr["request"].(map[string]any)["id"].(string)
	w.ShareCodePrivate = o.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": w.Sites["private"].SiteID}).
		Expect(http.StatusCreated).Str("code")

	// Privacy, notifications, reports.
	w.Export = o.Post("/v1/me/data-exports", nil).Expect(http.StatusAccepted).Str("id")
	w.Report = o.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": w.Stranger.ID, "reason": "spam"}).
		Expect(http.StatusCreated).Str("id")
	env.Eventually(func() bool {
		items := o.Get("/v1/notifications").Expect(http.StatusOK).Map()["items"].([]any)
		if len(items) == 0 {
			return false
		}
		w.Notification = items[0].(map[string]any)["id"].(string)
		return true
	}, 20*time.Second, "owner notification")

	w.Device = o.Post("/v1/me/devices", map[string]any{"platform": "ios", "push_provider": "apns", "push_token": "tok-" + o.ID}).
		Expect(http.StatusCreated).Str("id")
	buildShop(t, w)
	buildMarket(t, w)

	// Suspended: a moderator suspends the account (sessions are revoked; re-issue one so it can still call the API).
	w.Moderator.Post("/v1/admin/actions", map[string]any{"action": "suspend_user", "target_type": "user",
		"target_id": w.Suspended.ID, "reason": "test"}).Expect(http.StatusCreated)
	return w
}

func buildShop(t *testing.T, w *World) {
	t.Helper()
	o, b := w.Owner, w.Friend
	w.Business = o.Put("/v1/me/business", map[string]any{"name": "Secret shop", "category": "ceramics",
		"accepts_orders": true, "accepts_bookings": true}).Expect(http.StatusOK).Str("id")
	w.ProductActive = o.Post("/v1/me/business/products", map[string]any{"title": "Moon jar", "price_amount": 32000, "stock": 50}).
		Expect(http.StatusCreated).Str("id")
	w.ProductDraft = o.Post("/v1/me/business/products", map[string]any{"title": "Secret draft product", "price_amount": 1,
		"status": "draft"}).Expect(http.StatusCreated).Str("id")
	all := map[string]any{}
	for _, d := range []string{"mon", "tue", "wed", "thu", "fri", "sat", "sun"} {
		all[d] = []any{map[string]any{"start": "00:00", "end": "23:59"}}
	}
	w.Service = o.Post("/v1/me/business/services", map[string]any{"title": "Wheel class", "duration_minutes": 60,
		"price_amount": 65000, "capacity": 5, "availability": all}).Expect(http.StatusCreated).Str("id")
	b.Post("/v1/cart/items", map[string]any{"product_id": w.ProductActive}).Expect(http.StatusOK)
	res := b.WithHeader("Idempotency-Key", "sec-checkout-1").Post("/v1/checkout", map[string]any{"business_id": w.Business,
		"shipping": map[string]any{"name": "Secret buyer", "phone": "010-1234-5678", "address": map[string]any{"line1": "Secret street 1", "country": "KR"}}}).
		Expect(http.StatusCreated).Map()
	w.Order = res["order"].(map[string]any)["id"].(string)
	w.Payment = res["payment"].(map[string]any)["id"].(string)
	add := b.Post("/v1/cart/items", map[string]any{"product_id": w.ProductActive}).Expect(http.StatusOK).Map()
	w.Cart = add["cart"].(map[string]any)["id"].(string)
	w.CartItem = b.Get("/v1/carts/" + w.Cart).Expect(http.StatusOK).Map()["items"].([]any)[0].(map[string]any)["id"].(string)
	from := time.Now().UTC().Add(48 * time.Hour)
	av := w.Anon.Get("/v1/services/" + w.Service + "/availability?from=" + url.QueryEscape(from.Format(time.RFC3339)) +
		"&to=" + url.QueryEscape(from.Add(72*time.Hour).Format(time.RFC3339))).Expect(http.StatusOK).Map()["items"].([]any)
	slot := av[0].(map[string]any)["start"].(string)
	w.Booking = b.Post("/v1/services/"+w.Service+"/bookings", map[string]any{"slot": slot, "note": "secret note"}).
		Expect(http.StatusCreated).Map()["booking"].(map[string]any)["id"].(string)
	w.Inquiry = b.Post("/v1/businesses/"+w.Business+"/inquiries", map[string]any{"subject": "Secret inquiry", "body": "private question"}).
		Expect(http.StatusCreated).Str("id")
}

func buildMarket(t *testing.T, w *World) {
	t.Helper()
	o, f, env := w.Owner, w.Friend, w.Env
	w.ListingHidden = listingOf(t, env, o, "Secret hidden listing", "published")
	w.ListingDraft = listingOf(t, env, o, "Secret draft listing", "draft")
	w.Acquisition = f.Post("/v1/marketplace/listings/"+w.ListingHidden+"/acquire", nil).Expect(http.StatusCreated).Str("id")
	w.Review = f.Post("/v1/marketplace/listings/"+w.ListingHidden+"/reviews", map[string]any{"rating": 5,
		"body": "Secret review text"}).Expect(http.StatusCreated).Str("id")
	w.Moderator.Post("/v1/admin/actions", map[string]any{"action": "hide_content", "target_type": "listing",
		"target_id": w.ListingHidden, "reason": "test"}).Expect(http.StatusCreated)

	w.Closer = env.NewUser()
	w.ClosedBusiness = w.Closer.Put("/v1/me/business", map[string]any{"name": "Secret closed shop", "category": "ceramics",
		"accepts_orders": true}).Expect(http.StatusOK).Str("id")
	w.ClosedProduct = w.Closer.Post("/v1/me/business/products", map[string]any{"title": "Secret closed product",
		"price_amount": 100}).Expect(http.StatusCreated).Str("id")
	w.Closer.Put("/v1/me/business", map[string]any{"name": "Secret closed shop", "category": "ceramics",
		"status": "closed"}).Expect(http.StatusOK)
}

func befriend(t *testing.T, a, b *testkit.User) {
	t.Helper()
	fr := a.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).Expect(http.StatusCreated).Map()
	id := fr["request"].(map[string]any)["id"].(string)
	b.Post("/v1/friend-requests/"+id+"/accept", nil).Expect(http.StatusOK)
}

func postStory(t *testing.T, owner *testkit.User, visibility string) (storyID, siteID string) {
	t.Helper()
	siteID = sitestest.CreateSite(t, owner, sitestest.Sample("story"), sitestest.Options{Visibility: visibility})
	ver := sitestest.SaveVersion(t, owner, siteID, "story")
	st := owner.Post("/v1/stories", map[string]any{"site_id": siteID, "version_id": ver}).Expect(http.StatusCreated).Map()
	return st["id"].(string), siteID
}

// pngBytes is a valid 4×4 PNG.
func pngBytes() []byte {
	var buf bytes.Buffer
	_ = png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 4)))
	return buf.Bytes()
}

// actors returns the viewers of the matrix, by name.
func (w *World) actors() []actor {
	return []actor{
		{"anonymous", w.Anon, ""}, {"owner", w.Owner.Client, w.Owner.ID}, {"follower", w.Follower.Client, w.Follower.ID},
		{"friend", w.Friend.Client, w.Friend.ID}, {"stranger", w.Stranger.Client, w.Stranger.ID},
		{"blocked_by_owner", w.BlockedByOwner.Client, w.BlockedByOwner.ID}, {"blocker", w.Blocker.Client, w.Blocker.ID},
		{"muter", w.Muter.Client, w.Muter.ID}, {"moderator", w.Moderator.Client, w.Moderator.ID},
	}
}

type actor struct {
	Name string
	C    *testkit.Client
	ID   string
}

func contains(body []byte, needles ...string) string {
	s := string(body)
	for _, n := range needles {
		if n != "" && strings.Contains(s, n) {
			return n
		}
	}
	return ""
}

func fmtStatus(r *testkit.Response) string { return fmt.Sprintf("%d %s", r.Status, r.Code()) }
