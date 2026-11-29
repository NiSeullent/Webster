package engage

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// ReactionKinds = host.ts REACTION_KINDS.
var ReactionKinds = []string{"like", "love", "wow", "fire", "clap"}

type reactionCounts struct {
	Like int `json:"like"`
	Love int `json:"love"`
	Wow  int `json:"wow"`
	Fire int `json:"fire"`
	Clap int `json:"clap"`
}

type reactionSummary struct {
	TargetType  string         `json:"target_type"`
	TargetID    string         `json:"target_id"`
	Counts      reactionCounts `json:"counts"`
	Total       int            `json:"total"`
	ViewerKinds []string       `json:"viewer_kinds"`
}

// summary counts reactions per kind (not adjusted for blocks, data-model.md §10) and the viewer's kinds.
func (m *Module) summary(ctx context.Context, v types.Viewer, targetType, targetID string) (reactionSummary, error) {
	s := reactionSummary{TargetType: targetType, TargetID: targetID, ViewerKinds: []string{}}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT kind, count(*)::int FROM reactions WHERE target_type = $1 AND target_id = $2
		GROUP BY kind`, targetType, targetID)
	if err != nil {
		return s, err
	}
	for rows.Next() {
		var k string
		var n int
		if err := rows.Scan(&k, &n); err != nil {
			rows.Close()
			return s, err
		}
		switch k {
		case "like":
			s.Counts.Like = n
		case "love":
			s.Counts.Love = n
		case "wow":
			s.Counts.Wow = n
		case "fire":
			s.Counts.Fire = n
		case "clap":
			s.Counts.Clap = n
		}
		s.Total += n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return s, err
	}
	kinds, err := m.ViewerKinds(ctx, v.UserID, targetType, []string{targetID})
	if err != nil {
		return s, err
	}
	if k := kinds[targetID]; k != nil {
		s.ViewerKinds = k
	}
	return s, nil
}

func (m *Module) react(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
		Kind       string `json:"kind"`
		Op         string `json:"op"`
		BuildID    string `json:"build_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	t, err := m.ResolveTarget(ctx, in.TargetType, in.TargetID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.TargetType == "comment" {
		if _, err := m.viewTarget(ctx, v, "comment", in.TargetID); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	d, err := m.d.Policy.CanReact(ctx, v, t.PolicyRef())
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	op := in.Op
	if op == "" {
		op = "toggle"
	}
	var build *string
	if in.BuildID != "" {
		build = &in.BuildID
	}
	active := false
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM reactions WHERE user_id = $1 AND target_type = $2
			AND target_id = $3 AND kind = $4)`, v.UserID, t.Type, t.ID, in.Kind).Scan(&exists); err != nil {
			return err
		}
		want := !exists
		switch op {
		case "set":
			want = true
		case "unset":
			want = false
		}
		active = want
		if want == exists {
			return nil
		}
		delta := 1
		if want {
			tag, err := tx.Exec(ctx, `INSERT INTO reactions (user_id, target_type, target_id, kind, site_id, build_id)
				VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, v.UserID, t.Type, t.ID, in.Kind, t.SiteID, build)
			if err != nil || tag.RowsAffected() == 0 {
				return err
			}
		} else {
			delta = -1
			tag, err := tx.Exec(ctx, `DELETE FROM reactions WHERE user_id = $1 AND target_type = $2 AND target_id = $3
				AND kind = $4`, v.UserID, t.Type, t.ID, in.Kind)
			if err != nil || tag.RowsAffected() == 0 {
				return err
			}
		}
		if t.Type == "comment" {
			if _, err := tx.Exec(ctx, `UPDATE comments SET reaction_count = greatest(0, reaction_count + $2) WHERE id = $1`,
				t.ID, delta); err != nil {
				return err
			}
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.engage.reacted", bus.UserActor(v.UserID), map[string]any{
			"user_id": v.UserID, "target_type": t.Type, "target_id": t.ID, "site_id": t.SiteID,
			// owner_id is whoever owns the reacted object (the comment author for comments); site_owner_id is kept
			// for consumers that need the containing site's owner.
			"owner_id": t.OwnerID(), "site_owner_id": t.siteOwner(),
			"kind": in.Kind, "active": want})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	s, err := m.summary(ctx, v, t.Type, t.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"kind": in.Kind, "active": active, "summary": s})
}

func (m *Module) getReactionSummary(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	q := r.URL.Query()
	t, err := m.viewTarget(ctx, v, q.Get("target_type"), q.Get("target_id"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	s, err := m.summary(ctx, v, t.Type, t.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, s)
}

type reactor struct {
	User      types.UserSummary `json:"user"`
	Kinds     []string          `json:"kinds"`
	ReactedAt time.Time         `json:"reacted_at"`
}

func (m *Module) listReactors(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	q := r.URL.Query()
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	t, err := m.viewTarget(ctx, v, q.Get("target_type"), q.Get("target_id"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k httpx.TimeKey
	if err := decodeCursor(r, "listReactors", p, &k); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var ct *time.Time
	if p.Cursor != "" {
		ct = &k.T
	}
	kind := q.Get("kind")
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT user_id, array_agg(kind ORDER BY kind), max(created_at) AS at FROM reactions
		WHERE target_type = $1 AND target_id = $2 AND ($3::text = '' OR kind = $3) GROUP BY user_id
		HAVING $4::timestamptz IS NULL OR (max(created_at), user_id) < ($4, $5)
		ORDER BY at DESC, user_id DESC LIMIT $6`, t.Type, t.ID, kind, ct, k.ID, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	type row struct {
		id    string
		kinds []string
		at    time.Time
	}
	var list []row
	for rows.Next() {
		var x row
		if err := rows.Scan(&x.id, &x.kinds, &x.at); err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, x)
	}
	rows.Close()
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor("listReactors", httpx.TimeKey{T: last.at, ID: last.id})
	}
	var idList []string
	for _, x := range list {
		idList = append(idList, x.id)
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, idList, policy.SurfaceProfile)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	sums, err := m.users.SummaryDTOs(ctx, idList, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []reactor{}
	for _, x := range list {
		if u, ok := sums[x.id]; ok && vis[x.id] {
			items = append(items, reactor{User: u, Kinds: x.kinds, ReactedAt: x.at.UTC()})
		}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}
