package dm_test

import (
	"net/http"
	"testing"

	"webster/server/internal/kernel"
	"webster/server/internal/social"
	"webster/server/internal/testkit"
)

// A block through the real blockUser route runs dm's social.BlockListener inside the block transaction: pending
// message requests between the pair are declined (both directions) and the blocker's direct conversation is archived.
func TestBlockListenerDeclinesRequestsAndArchives(t *testing.T) {
	env := testkit.Start(t)
	if _, ok := kernel.Lookup[social.BlockListener](env.Deps.Registry); !ok {
		t.Fatal("dm must provide social.BlockListener")
	}
	a := env.NewUser()
	b := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_dm": "followers"}})
	c := env.NewUser()
	// A → B becomes a request (A does not follow B).
	req := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}, "message": text("hello?")}).
		Expect(http.StatusCreated).Map()
	reqConv := req["id"].(string)
	if len(items(b.Get("/v1/message-requests"))) != 1 {
		t.Fatal("expected a pending request")
	}
	// C and B have an active direct conversation; B blocks C later.
	follow(env, c.ID, b.ID)
	cb := c.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}, "message": text("hi B")}).
		Expect(http.StatusCreated).Map()
	cbID := cb["id"].(string)

	// B blocks A through the API: the request is declined and B's requested membership leaves.
	b.Put("/v1/blocks/"+a.ID, nil).Expect(http.StatusNoContent)
	if n := env.QueryInt(`SELECT count(*) FROM message_requests WHERE conversation_id = $1 AND status = 'pending'`, reqConv); n != 0 {
		t.Fatal("pending request not declined on block")
	}
	if n := env.QueryInt(`SELECT count(*) FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND state = 'left'`, reqConv, b.ID); n != 1 {
		t.Fatal("blocker's requested membership should leave")
	}
	if len(items(b.Get("/v1/message-requests"))) != 0 {
		t.Fatal("declined request still listed")
	}

	// B blocks C: B's membership of the direct conversation is archived (C's is untouched).
	b.Put("/v1/blocks/"+c.ID, nil).Expect(http.StatusNoContent)
	if n := env.QueryInt(`SELECT count(*) FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND archived`, cbID, b.ID); n != 1 {
		t.Fatal("blocker's direct conversation not archived")
	}
	if n := env.QueryInt(`SELECT count(*) FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND archived`, cbID, c.ID); n != 0 {
		t.Fatal("blocked user's membership must not change")
	}
	for _, cv := range items(b.Get("/v1/conversations")) {
		if cv["id"] == cbID {
			t.Fatal("archived conversation still in the blocker's inbox")
		}
	}
	// A pending request in the other direction (blocker → blocked) is declined too.
	d := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_dm": "followers"}})
	b.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{d.ID}, "message": text("hey D")}).
		Expect(http.StatusCreated)
	if n := env.QueryInt(`SELECT count(*) FROM message_requests WHERE from_user_id = $1 AND to_user_id = $2 AND status = 'pending'`, b.ID, d.ID); n != 1 {
		t.Fatal("expected B's outgoing request")
	}
	b.Put("/v1/blocks/"+d.ID, nil).Expect(http.StatusNoContent)
	if n := env.QueryInt(`SELECT count(*) FROM message_requests WHERE from_user_id = $1 AND to_user_id = $2 AND status = 'pending'`, b.ID, d.ID); n != 0 {
		t.Fatal("outgoing request not declined")
	}
}
