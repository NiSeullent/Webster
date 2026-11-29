package engage_test

import (
	"fmt"
	"net/http"
	"testing"

	"webster/server/internal/engage"
	"webster/server/internal/kernel"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func src(title string) map[string]string {
	return map[string]string{"main.wview": fmt.Sprintf(`webster 1.0

site {
  title: %q
  kind: page
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { %q }
  }
}
`, title, title)}
}

func ids(t *testing.T, r *testkit.Response, key string) []string {
	t.Helper()
	var out []string
	for _, x := range r.Map()["items"].([]any) {
		m := x.(map[string]any)
		switch key {
		case "id":
			out = append(out, m["id"].(string))
		case "user":
			out = append(out, m["user"].(map[string]any)["id"].(string))
		case "target":
			out = append(out, m["target_id"].(string))
		}
	}
	return out
}

func TestComments(t *testing.T) {
	env := testkit.Start(t)
	owner, a, b := env.NewUser(), env.NewUser(), env.NewUser()
	p := sitestest.PublishFull(t, env, owner, src("Commented"))
	site := p.SiteID
	list := func(u *testkit.Client) []string {
		return ids(t, u.Get("/v1/comments?target_type=site&target_id="+site), "id")
	}

	c1 := a.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "  First! @" + b.Handle + "  "}).
		Expect(http.StatusCreated).Map()
	if c1["body"] != "First! @"+b.Handle || c1["depth"].(float64) != 0 || len(c1["mentions"].([]any)) != 1 {
		t.Fatalf("comment: %v", c1)
	}
	c2 := b.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "Second"}).Expect(http.StatusCreated).Map()
	// Replies: a reply to a reply hangs off the root with reply_to.
	r1 := b.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "reply", "parent_id": c1["id"]}).
		Expect(http.StatusCreated).Map()
	r2 := a.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "reply 2", "parent_id": r1["id"]}).
		Expect(http.StatusCreated).Map()
	if r2["parent_id"] != c1["id"] || r2["depth"].(float64) != 1 || r2["reply_to"].(map[string]any)["comment_id"] != r1["id"] {
		t.Fatalf("reply to reply: %v", r2)
	}
	if got := ids(t, env.Client().Get("/v1/comments/"+c1["id"].(string)+"/replies").Expect(http.StatusOK), "id"); len(got) != 2 ||
		got[0] != r1["id"] {
		t.Fatalf("replies: %v", got)
	}
	if g := env.Client().Get("/v1/comments/" + c1["id"].(string)).Expect(http.StatusOK).Map(); g["reply_count"].(float64) != 2 {
		t.Fatalf("reply_count: %v", g)
	}
	// Newest first; pinned first (owner only, at most 3).
	if got := list(env.Client()); len(got) != 2 || got[0] != c2["id"] {
		t.Fatalf("list: %v", got)
	}
	a.Put("/v1/comments/"+c1["id"].(string)+"/pin", nil).ExpectError(http.StatusForbidden, "forbidden")
	owner.Put("/v1/comments/"+c1["id"].(string)+"/pin", nil).Expect(http.StatusNoContent)
	owner.Put("/v1/comments/"+r1["id"].(string)+"/pin", nil).ExpectError(http.StatusConflict, "conflict")
	if got := list(env.Client()); got[0] != c1["id"] {
		t.Fatalf("pinned first: %v", got)
	}
	for i := 0; i < 3; i++ {
		c := a.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": fmt.Sprint("more ", i)}).
			Expect(http.StatusCreated).Map()
		if i < 2 {
			owner.Put("/v1/comments/"+c["id"].(string)+"/pin", nil).Expect(http.StatusNoContent)
		} else {
			owner.Put("/v1/comments/"+c["id"].(string)+"/pin", nil).ExpectError(http.StatusConflict, "conflict")
		}
	}
	owner.Delete("/v1/comments/" + c1["id"].(string) + "/pin").Expect(http.StatusNoContent)
	// Paging and sort=top.
	pg := env.Client().Get("/v1/comments?target_type=site&target_id=" + site + "&limit=2").Expect(http.StatusOK).Map()
	if pg["next_cursor"] == nil {
		t.Fatal("expected a cursor")
	}
	env.Client().Get("/v1/comments?target_type=site&target_id=" + site + "&limit=2&cursor=" + testkit.Q(pg["next_cursor"].(string))).
		Expect(http.StatusOK)
	if top := ids(t, env.Client().Get("/v1/comments?target_type=site&target_id="+site+"&sort=top"), "id"); len(top) != 5 {
		t.Fatalf("top: %v", top)
	}
	// Edit (author only), delete (author, owner) → tombstone while replies exist.
	b.Patch("/v1/comments/"+c1["id"].(string), map[string]any{"body": "hijack"}).ExpectError(http.StatusForbidden, "forbidden")
	e := a.Patch("/v1/comments/"+c1["id"].(string), map[string]any{"body": "First (edited)"}).Expect(http.StatusOK).Map()
	if e["edited_at"] == nil || e["mentions"].([]any) == nil || len(e["mentions"].([]any)) != 0 {
		t.Fatalf("edit: %v", e)
	}
	b.Delete("/v1/comments/"+c1["id"].(string)).ExpectError(http.StatusForbidden, "forbidden")
	owner.Delete("/v1/comments/" + c1["id"].(string)).Expect(http.StatusNoContent)
	tomb := env.Client().Get("/v1/comments/" + c1["id"].(string)).Expect(http.StatusOK).Map()
	if tomb["deleted"] != true || tomb["body"] != "" || tomb["author"] != nil {
		t.Fatalf("tombstone: %v", tomb)
	}
	b.Delete("/v1/comments/" + c2["id"].(string)).Expect(http.StatusNoContent)
	env.Client().Get("/v1/comments/"+c2["id"].(string)).ExpectError(http.StatusNotFound, "not_found")
	if env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.engage.commented'`) != 7 ||
		env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.engage.comment_deleted'`) != 2 {
		t.Fatal("comment events")
	}

	// Comments on pages and the 404s of the contract.
	pageID := p.Pages[0]["id"].(string)
	a.Post("/v1/comments", map[string]any{"target_type": "page", "target_id": pageID, "body": "On a page"}).Expect(http.StatusCreated)
	a.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": "sit_00000000000000000000000000", "body": "x"}).
		ExpectError(http.StatusNotFound, "not_found")
	env.Client().Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "anon"}).
		ExpectError(http.StatusUnauthorized, "unauthenticated")
	a.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "   "}).
		ExpectError(http.StatusBadRequest, "validation_failed")

	// comments_enabled = false and who_can_comment.
	owner.Patch("/v1/studio/sites/"+site, map[string]any{"comments_enabled": false}).Expect(http.StatusOK)
	a.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "x"}).ExpectError(http.StatusForbidden, "forbidden")
	owner.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "owner can"}).Expect(http.StatusCreated)
	strict := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_comment": "followers"}})
	s2, _ := sitestest.Publish(t, env, strict, src("Strict"))
	a.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": s2, "body": "x"}).ExpectError(http.StatusForbidden, "privacy_restricted")
	a.Put("/v1/users/"+strict.ID+"/follow", nil).Expect(http.StatusOK)
	a.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": s2, "body": "now ok"}).Expect(http.StatusCreated)

	// Blocks hide comments both ways and forbid commenting.
	b.Put("/v1/users/"+strict.ID+"/follow", nil).Expect(http.StatusOK)
	cb := b.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": s2, "body": "from b"}).Expect(http.StatusCreated).Map()
	a.Put("/v1/blocks/"+b.ID, nil).Expect(http.StatusNoContent)
	for _, u := range []*testkit.Client{a.Client} { // the blocker no longer sees the blocked author
		for _, id := range ids(t, u.Get("/v1/comments?target_type=site&target_id="+s2), "id") {
			if id == cb["id"] {
				t.Fatal("blocked author's comment visible")
			}
		}
	}
	a.Get("/v1/comments/"+cb["id"].(string)).ExpectError(http.StatusNotFound, "not_found")
	if got := ids(t, b.Get("/v1/comments?target_type=site&target_id="+s2), "id"); len(got) != 1 {
		t.Fatalf("b sees a's comment: %v", got)
	}
	// Followers-only site: invisible to others.
	owner.Patch("/v1/studio/sites/"+site, map[string]any{"visibility": "followers"}).Expect(http.StatusOK)
	a.Get("/v1/comments?target_type=site&target_id="+site).ExpectError(http.StatusNotFound, "not_found")
}

func TestReactionsAndBookmarks(t *testing.T) {
	env := testkit.Start(t)
	owner, a, b := env.NewUser(), env.NewUser(), env.NewUser()
	p := sitestest.PublishFull(t, env, owner, src("Reactable"))
	site := p.SiteID
	react := func(u *testkit.User, kind, op string) map[string]any {
		body := map[string]any{"target_type": "site", "target_id": site, "kind": kind}
		if op != "" {
			body["op"] = op
		}
		return u.Post("/v1/reactions", body).Expect(http.StatusOK).Map()
	}
	if r := react(a, "like", ""); r["active"] != true || r["summary"].(map[string]any)["total"].(float64) != 1 {
		t.Fatalf("react: %v", r)
	}
	react(a, "fire", "")
	react(b, "like", "set")
	react(b, "like", "set") // idempotent
	if r := react(a, "like", ""); r["active"] != false {
		t.Fatalf("toggle off: %v", r)
	}
	react(a, "like", "unset")
	sum := a.Get("/v1/reactions/summary?target_type=site&target_id=" + site).Expect(http.StatusOK).Map()
	if sum["total"].(float64) != 2 || sum["counts"].(map[string]any)["like"].(float64) != 1 ||
		len(sum["viewer_kinds"].([]any)) != 1 || sum["viewer_kinds"].([]any)[0] != "fire" {
		t.Fatalf("summary: %v", sum)
	}
	if got := ids(t, env.Client().Get("/v1/reactions?target_type=site&target_id="+site).Expect(http.StatusOK), "user"); len(got) != 2 {
		t.Fatalf("reactors: %v", got)
	}
	if got := ids(t, env.Client().Get("/v1/reactions?target_type=site&target_id="+site+"&kind=like").Expect(http.StatusOK), "user"); len(got) != 1 || got[0] != b.ID {
		t.Fatalf("like reactors: %v", got)
	}
	// Reactions on comments update reaction_count.
	c := b.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "hi"}).Expect(http.StatusCreated).Map()
	a.Post("/v1/reactions", map[string]any{"target_type": "comment", "target_id": c["id"], "kind": "clap"}).Expect(http.StatusOK)
	if g := a.Get("/v1/comments/" + c["id"].(string)).Expect(http.StatusOK).Map(); g["reaction_count"].(float64) != 1 ||
		g["viewer_reactions"].([]any)[0] != "clap" {
		t.Fatalf("comment reaction: %v", g)
	}
	// reactions_enabled = false; anonymous; unknown targets.
	owner.Patch("/v1/studio/sites/"+site, map[string]any{"reactions_enabled": false}).Expect(http.StatusOK)
	a.Post("/v1/reactions", map[string]any{"target_type": "site", "target_id": site, "kind": "wow"}).ExpectError(http.StatusForbidden, "forbidden")
	env.Client().Post("/v1/reactions", map[string]any{"target_type": "site", "target_id": site, "kind": "wow"}).
		ExpectError(http.StatusUnauthorized, "unauthenticated")
	a.Get("/v1/reactions/summary?target_type=site&target_id=sit_00000000000000000000000000").ExpectError(http.StatusNotFound, "not_found")
	owner.Patch("/v1/studio/sites/"+site, map[string]any{"reactions_enabled": true}).Expect(http.StatusOK)

	// Bookmarks: private, deduplicated, hidden when the target becomes invisible.
	a.Put("/v1/bookmarks/site/"+site, nil).Expect(http.StatusOK)
	a.Put("/v1/bookmarks/site/"+site, nil).Expect(http.StatusOK)
	a.Put("/v1/bookmarks/page/"+p.Pages[0]["id"].(string), nil).Expect(http.StatusOK)
	bm := a.Get("/v1/bookmarks").Expect(http.StatusOK).Map()["items"].([]any)
	if len(bm) != 2 || bm[0].(map[string]any)["page"] == nil || bm[1].(map[string]any)["site"].(map[string]any)["id"] != site {
		t.Fatalf("bookmarks: %v", bm)
	}
	if len(b.Get("/v1/bookmarks").Expect(http.StatusOK).Map()["items"].([]any)) != 0 {
		t.Fatal("bookmarks leak across users")
	}
	r := a.Delete("/v1/bookmarks/site/" + site).Expect(http.StatusOK).Map()
	if r["bookmarked"] != false {
		t.Fatalf("remove: %v", r)
	}
	a.Put("/v1/bookmarks/site/"+site, nil).Expect(http.StatusOK)
	vs, _ := kernel.Lookup[engage.Reader](env.Deps.Registry)
	st, err := vs.ViewerState(t.Context(), a.Viewer(), site)
	if err != nil || !st.Bookmarked || len(st.Reactions) != 1 {
		t.Fatalf("viewer state: %+v %v", st, err)
	}
	owner.Put("/v1/blocks/"+a.ID, nil).Expect(http.StatusNoContent)
	if len(a.Get("/v1/bookmarks").Expect(http.StatusOK).Map()["items"].([]any)) != 0 {
		t.Fatal("bookmark of a blocked owner's site still listed")
	}
	a.Put("/v1/bookmarks/site/"+site, nil).ExpectError(http.StatusNotFound, "not_found")
	a.Post("/v1/reactions", map[string]any{"target_type": "site", "target_id": site, "kind": "wow"}).ExpectError(http.StatusNotFound, "not_found")
	if env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.engage.reacted'`) < 5 ||
		env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.engage.bookmarked'`) != 4 {
		t.Fatal("engagement events")
	}
}

func TestCollections(t *testing.T) {
	env := testkit.Start(t)
	owner, a, b := env.NewUser(), env.NewUser(), env.NewUser()
	var sites []string
	for i := 0; i < 3; i++ {
		s, _ := sitestest.Publish(t, env, owner, src(fmt.Sprint("Item ", i)))
		sites = append(sites, s)
	}
	col := a.Post("/v1/collections", map[string]any{"title": " Favourites ", "visibility": "public"}).Expect(http.StatusCreated).Map()
	cid := col["id"].(string)
	if col["title"] != "Favourites" || col["item_count"].(float64) != 0 || col["share_url"] == "" {
		t.Fatalf("collection: %v", col)
	}
	priv := a.Post("/v1/collections", map[string]any{"title": "Secret"}).Expect(http.StatusCreated).Map()
	if priv["visibility"] != "private" {
		t.Fatalf("default visibility: %v", priv)
	}
	for _, s := range sites {
		a.Post("/v1/collections/"+cid+"/items", map[string]any{"target_type": "site", "target_id": s}).Expect(http.StatusCreated)
	}
	a.Post("/v1/collections/"+cid+"/items", map[string]any{"target_type": "site", "target_id": sites[0]}).
		ExpectError(http.StatusConflict, "already_exists")
	// Insert before the first, move the last after the first.
	extra, _ := sitestest.Publish(t, env, owner, src("Extra"))
	a.Post("/v1/collections/"+cid+"/items", map[string]any{"target_type": "site", "target_id": extra, "before": sites[0],
		"note": "top pick"}).Expect(http.StatusCreated)
	a.Patch("/v1/collections/"+cid+"/items/site/"+sites[2], map[string]any{"after": extra}).Expect(http.StatusOK)
	order := ids(t, b.Get("/v1/collections/"+cid+"/items").Expect(http.StatusOK), "target")
	want := []string{extra, sites[2], sites[0], sites[1]}
	if fmt.Sprint(order) != fmt.Sprint(want) {
		t.Fatalf("order %v want %v", order, want)
	}
	pg := b.Get("/v1/collections/" + cid + "/items?limit=3").Expect(http.StatusOK).Map()
	rest := ids(t, b.Get("/v1/collections/"+cid+"/items?limit=3&cursor="+testkit.Q(pg["next_cursor"].(string))).Expect(http.StatusOK), "target")
	if len(rest) != 1 || rest[0] != sites[1] {
		t.Fatalf("item page 2: %v", rest)
	}
	if g := b.Get("/v1/collections/" + cid).Expect(http.StatusOK).Map(); g["item_count"].(float64) != 4 {
		t.Fatalf("item_count: %v", g)
	}
	// Visibility of collections and of their items.
	b.Get("/v1/collections/"+priv["id"].(string)).ExpectError(http.StatusNotFound, "not_found")
	if got := ids(t, b.Get("/v1/users/"+a.ID+"/collections").Expect(http.StatusOK), "id"); len(got) != 1 || got[0] != cid {
		t.Fatalf("user collections: %v", got)
	}
	if got := ids(t, a.Get("/v1/collections").Expect(http.StatusOK), "id"); len(got) != 2 {
		t.Fatalf("my collections: %v", got)
	}
	owner.Patch("/v1/studio/sites/"+sites[1], map[string]any{"visibility": "private"}).Expect(http.StatusOK)
	if got := ids(t, b.Get("/v1/collections/"+cid+"/items").Expect(http.StatusOK), "target"); len(got) != 3 {
		t.Fatalf("private item leaked: %v", got)
	}
	// Owner-only writes.
	b.Patch("/v1/collections/"+cid, map[string]any{"title": "x"}).ExpectError(http.StatusForbidden, "forbidden")
	b.Post("/v1/collections/"+cid+"/items", map[string]any{"target_type": "site", "target_id": sites[0]}).ExpectError(http.StatusForbidden, "forbidden")
	u := a.Patch("/v1/collections/"+cid, map[string]any{"title": "Renamed", "visibility": "followers"}).Expect(http.StatusOK).Map()
	if u["title"] != "Renamed" {
		t.Fatalf("update: %v", u)
	}
	b.Get("/v1/collections/"+cid).ExpectError(http.StatusNotFound, "not_found")
	b.Put("/v1/users/"+a.ID+"/follow", nil).Expect(http.StatusOK)
	b.Get("/v1/collections/" + cid).Expect(http.StatusOK)
	a.Delete("/v1/collections/" + cid + "/items/site/" + sites[0]).Expect(http.StatusNoContent)
	a.Delete("/v1/collections/"+cid+"/items/site/"+sites[0]).ExpectError(http.StatusNotFound, "not_found")
	a.Delete("/v1/collections/" + cid).Expect(http.StatusNoContent)
	a.Get("/v1/collections/"+cid).ExpectError(http.StatusNotFound, "not_found")
}

func TestKeyBetween(t *testing.T) {
	prev := ""
	keys := []string{}
	for i := 0; i < 50; i++ { // appends
		k := engage.KeyBetween(prev, "")
		if prev != "" && !(prev < k) {
			t.Fatalf("append order %q !< %q", prev, k)
		}
		keys = append(keys, k)
		prev = k
	}
	lo, hi := keys[0], keys[1]
	for i := 0; i < 40; i++ { // repeated inserts in one gap
		m := engage.KeyBetween(lo, hi)
		if !(lo < m && m < hi) {
			t.Fatalf("between %q %q gave %q", lo, hi, m)
		}
		hi = m
	}
	if f := engage.KeyBetween("", keys[0]); !(f < keys[0]) {
		t.Fatalf("prepend %q", f)
	}
	if engage.EvenKey(0, 3) >= engage.EvenKey(1, 3) || engage.EvenKey(1, 3) >= engage.EvenKey(2, 3) {
		t.Fatal("even keys not ordered")
	}
}
