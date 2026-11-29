// Package seed creates the initial data of a development or demo installation (`webster seed`): an admin, a
// moderator and eight demo users with profiles, privacy variety, follows and friendships, then runs every module's
// kernel.Seeder (Agent 09 adds sample sites this way). It is idempotent: existing handles are reused.
// Accounts and passwords are documented in docs/ops/seed.md.
package seed

import (
	"context"
	"fmt"
	"log/slog"

	"webster/server/internal/auth"
	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/db"
	"webster/server/internal/social"
	"webster/server/internal/users"
)

// DefaultPassword is the demo password when WEBSTER_SEED_PASSWORD is unset (never use seeding in production).
const DefaultPassword = "webster-demo-2026"

// Account describes a seeded user.
type Account struct {
	Handle      string
	Email       string
	DisplayName string
	Bio         string
	Location    string
	Links       []users.Link
	Roles       []string
	Privacy     map[string]any // privacy_settings overrides
}

// Accounts is the fixed seed set.
var Accounts = []Account{
	{Handle: "webster_admin", Email: "admin@webster.local", DisplayName: "WEBSTER Admin", Bio: "Platform administrator.",
		Roles: []string{"admin"}},
	{Handle: "webster_mod", Email: "moderator@webster.local", DisplayName: "WEBSTER Moderator", Bio: "Keeps the community safe.",
		Roles: []string{"moderator"}},
	{Handle: "jiwoo.kim", Email: "jiwoo@demo.webster.local", DisplayName: "김지우 Jiwoo Kim", Bio: "Product designer in Seoul. 조용한 소프트웨어를 만듭니다.",
		Location: "Seoul", Links: []users.Link{{Label: "Portfolio", URL: "https://example.com/jiwoo"}}},
	{Handle: "minseo.park", Email: "minseo@demo.webster.local", DisplayName: "박민서 Minseo Park", Bio: "Illustrator · 매일 한 장씩.",
		Location: "Busan"},
	{Handle: "hana.lee", Email: "hana@demo.webster.local", DisplayName: "이하나 Hana Lee", Bio: "Café owner. 핸드드립 좋아해요.",
		Location: "Jeju", Links: []users.Link{{Label: "Shop", URL: "https://example.com/hana-cafe"}}},
	{Handle: "juno.choi", Email: "juno@demo.webster.local", DisplayName: "최준오 Juno Choi", Bio: "Frontend engineer, weekend photographer.",
		Location: "Seongnam"},
	{Handle: "sora.jung", Email: "sora@demo.webster.local", DisplayName: "정소라 Sora Jung", Bio: "Writer. Friends-only diary.",
		Location: "Daejeon", Privacy: map[string]any{"profile_visibility": "friends", "who_can_dm": "friends"}},
	{Handle: "taeyang.kang", Email: "taeyang@demo.webster.local", DisplayName: "강태양 Taeyang Kang", Bio: "Running club · 5K every morning.",
		Location: "Incheon"},
	{Handle: "yuna.han", Email: "yuna@demo.webster.local", DisplayName: "한유나 Yuna Han", Bio: "Music producer. 비트 메이커.",
		Location: "Seoul", Privacy: map[string]any{"who_can_comment": "followers"}},
	{Handle: "dohyun.yoon", Email: "dohyun@demo.webster.local", DisplayName: "윤도현 Dohyun Yoon", Bio: "Small business owner (handmade ceramics).",
		Location: "Gwangju", Privacy: map[string]any{"followers_list_visibility": "private"}},
}

// Follows are directed edges (follower → followee).
var Follows = [][2]string{
	{"jiwoo.kim", "minseo.park"}, {"minseo.park", "jiwoo.kim"}, {"jiwoo.kim", "hana.lee"}, {"hana.lee", "jiwoo.kim"},
	{"juno.choi", "jiwoo.kim"}, {"sora.jung", "jiwoo.kim"}, {"jiwoo.kim", "sora.jung"}, {"taeyang.kang", "yuna.han"},
	{"yuna.han", "taeyang.kang"}, {"dohyun.yoon", "hana.lee"}, {"minseo.park", "yuna.han"}, {"juno.choi", "taeyang.kang"},
	{"hana.lee", "dohyun.yoon"}, {"yuna.han", "jiwoo.kim"},
}

// Friendships are symmetric pairs.
var Friendships = [][2]string{{"jiwoo.kim", "minseo.park"}, {"jiwoo.kim", "hana.lee"}, {"jiwoo.kim", "sora.jung"},
	{"taeyang.kang", "yuna.han"}, {"hana.lee", "dohyun.yoon"}}

// Run seeds the database through the assembled modules.
func Run(ctx context.Context, d *kernel.Deps, modules []kernel.Module, password string, log *slog.Logger) (*kernel.SeedContext, error) {
	if password == "" {
		password = DefaultPassword
	}
	accounts, err := kernel.MustLookup[auth.Accounts](d.Registry)
	if err != nil {
		return nil, err
	}
	reader, err := kernel.MustLookup[users.Reader](d.Registry)
	if err != nil {
		return nil, err
	}
	roles, err := kernel.MustLookup[moderation.RoleAdmin](d.Registry)
	if err != nil {
		return nil, err
	}
	sc := &kernel.SeedContext{Deps: d, Password: password, Users: map[string]kernel.SeedUser{}, Log: log}
	for _, a := range Accounts {
		id, _, err := reader.ResolveHandle(ctx, a.Handle)
		created := false
		if err != nil {
			id, err = accounts.CreateAccount(ctx, users.CreateUser{Handle: a.Handle, Email: a.Email, DisplayName: a.DisplayName,
				Locale: "ko-KR", Timezone: "Asia/Seoul"}, password)
			if err != nil {
				return nil, fmt.Errorf("seed %s: %w", a.Handle, err)
			}
			created = true
		}
		if created {
			links := a.Links
			if links == nil {
				links = []users.Link{}
			}
			if _, err := d.DB.Pool.Exec(ctx, `UPDATE profiles SET bio = $2, location = NULLIF($3, ''), links = $4::jsonb
				WHERE user_id = $1`, id, a.Bio, a.Location, mustJSON(links)); err != nil {
				return nil, err
			}
			for k, v := range a.Privacy {
				if _, err := d.DB.Pool.Exec(ctx, fmt.Sprintf(`UPDATE privacy_settings SET %s = $2 WHERE user_id = $1`,
					pgIdent(k)), id, v); err != nil {
					return nil, err
				}
			}
		}
		for _, r := range a.Roles {
			if err := roles.GrantRole(ctx, "", id, r); err != nil {
				return nil, err
			}
		}
		sc.Users[a.Handle] = kernel.SeedUser{ID: id, Handle: a.Handle, Email: a.Email, DisplayName: a.DisplayName, Roles: a.Roles}
		log.Info("seed: account", "handle", a.Handle, "created", created)
	}
	if w, ok := kernel.Lookup[social.Writer](d.Registry); ok {
		// The social module owns the graph: its writer keeps counters and emits the social.* events.
		if err := seedGraphWith(ctx, w, sc); err != nil {
			return nil, err
		}
	} else if err := seedGraph(ctx, d.DB, sc); err != nil {
		return nil, err
	}
	for _, m := range modules {
		if s, ok := m.(kernel.Seeder); ok {
			if err := s.Seed(ctx, sc); err != nil {
				return nil, fmt.Errorf("seed module %s: %w", m.Name(), err)
			}
			log.Info("seed: module", "module", m.Name())
		}
	}
	return sc, nil
}

// seedGraphWith creates the follows and friendships through social.Writer (idempotent: existing edges are kept).
func seedGraphWith(ctx context.Context, w social.Writer, sc *kernel.SeedContext) error {
	id := func(h string) string { return sc.Users[h].ID }
	for _, f := range Follows {
		if err := w.Follow(ctx, id(f[0]), id(f[1]), ""); err != nil {
			return err
		}
	}
	for _, f := range Friendships {
		if err := w.Befriend(ctx, id(f[0]), id(f[1])); err != nil {
			return err
		}
	}
	return nil
}

// seedGraph writes follows and friendships directly (fallback for registries without the social module), then
// recomputes the denormalised counters from the rows (idempotent).
func seedGraph(ctx context.Context, d *db.DB, sc *kernel.SeedContext) error {
	id := func(h string) string { return sc.Users[h].ID }
	for _, f := range Follows {
		if _, err := d.Pool.Exec(ctx, `INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
			id(f[0]), id(f[1])); err != nil {
			return err
		}
	}
	for _, f := range Friendships {
		if _, err := d.Pool.Exec(ctx, `INSERT INTO friendships (user_a, user_b) VALUES (least($1::text, $2::text), greatest($1::text, $2::text))
			ON CONFLICT DO NOTHING`, id(f[0]), id(f[1])); err != nil {
			return err
		}
	}
	var all []string
	for _, u := range sc.Users {
		all = append(all, u.ID)
	}
	_, err := d.Pool.Exec(ctx, `UPDATE profiles p SET
		follower_count = (SELECT count(*) FROM follows WHERE followee_id = p.user_id),
		following_count = (SELECT count(*) FROM follows WHERE follower_id = p.user_id),
		friend_count = (SELECT count(*) FROM friendships WHERE user_a = p.user_id OR user_b = p.user_id)
		WHERE p.user_id = ANY($1)`, all)
	return err
}

func pgIdent(s string) string {
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r == '_') {
			panic("seed: bad column " + s)
		}
	}
	return s
}
