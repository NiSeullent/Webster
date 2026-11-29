package pgsource_test

import (
	"context"
	"testing"

	"webster/server/internal/kernel"
	"webster/server/internal/policy"
	"webster/server/internal/policy/pgsource"
	"webster/server/internal/testkit"
	"webster/server/internal/users"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func TestRelationsFromSocialTables(t *testing.T) {
	env := testkit.Start(t)
	v, a, b, c, d := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2), ($2, $1), ($1, $3)`, v.ID, a.ID, b.ID)
	env.Exec(`INSERT INTO friendships (user_a, user_b) VALUES (least($1::text, $2::text), greatest($1::text, $2::text))`, v.ID, a.ID)
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2), ($3, $1)`, v.ID, c.ID, d.ID)
	env.Exec(`INSERT INTO mutes (muter_id, muted_id, mute_sites, mute_stories) VALUES ($1, $2, true, false)`, v.ID, b.ID)
	env.Exec(`INSERT INTO friend_requests (id, from_user_id, to_user_id) VALUES ('frq_01J9Z8Q4X3K7M2N5P6R8S9T0VW', $1, $2)`, b.ID, v.ID)
	src := pgsource.New(env.Deps.DB.Pool)
	m, err := src.Relations(context.Background(), v.ID, []string{a.ID, b.ID, c.ID, d.ID, v.ID})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]policy.Relation{
		a.ID: {Following: true, FollowedBy: true, Friend: true},
		b.ID: {Following: true, MuteSites: true},
		c.ID: {Blocking: true},
		d.ID: {BlockedBy: true},
		v.ID: {Self: true},
	}
	for id, w := range want {
		if m[id] != w {
			t.Errorf("%s: %+v want %+v", id, m[id], w)
		}
	}
	id, dir, err := src.PendingFriendRequest(context.Background(), v.ID, b.ID)
	if err != nil || id == "" || dir != "incoming" {
		t.Fatalf("friend request: %s %s %v", id, dir, err)
	}
	// The engine is wired to this source by default (bootstrap), and the users module is the status source.
	if _, ok := kernel.Lookup[users.FriendRequestLookup](env.Deps.Registry); !ok {
		t.Fatal("FriendRequestLookup default not provided")
	}
	ok, _ := env.Deps.Policy.CanListSite(context.Background(), v.Viewer(), policy.SiteRef{ID: "sit_X", OwnerID: b.ID,
		Visibility: "public", State: "published", Kind: "page"}, policy.SurfaceFeed)
	if ok {
		t.Fatal("muted owner's site listed in feed")
	}
}
