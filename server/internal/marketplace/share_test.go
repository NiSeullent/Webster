package marketplace_test

import (
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

// Listings are share targets (A10): marketplace registers a listing resolver with share, so short links and DM
// cards (dm.ShareTargets, provided by share) work for listings with the getListing visibility rule.
func TestListingShareTargets(t *testing.T) {
	env := testkit.Start(t)
	seller, buyer, friend := env.NewUser(), env.NewUser(), env.NewUser()
	lid, _ := listing(t, seller, env, templateProject("Mina"), map[string]any{"kind": "template", "title": "Name Card",
		"summary": "A one-page card"}, "NameCard")

	share := func(u *testkit.User, to string) *testkit.Response {
		return u.Post("/v1/conversations/share", map[string]any{"target_type": "listing", "target_id": lid,
			"user_ids": []string{to}, "client_id": "listing-share-" + u.ID[len(u.ID)-8:]})
	}
	// A draft is the seller's: nobody else can share it or create a link to it.
	share(buyer, friend.ID).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	buyer.Post("/v1/share/links", map[string]any{"target_type": "listing", "target_id": lid}).ExpectError(http.StatusForbidden, "forbidden")

	seller.Patch("/v1/marketplace/listings/"+lid, map[string]any{"status": "published"}).Expect(http.StatusOK)
	res := share(buyer, friend.ID).Expect(http.StatusCreated).Map()
	msg := res["messages"].([]any)[0].(map[string]any)
	card := msg["share"].(map[string]any)
	if card["available"] != true || card["title"] != "Name Card" || card["description"] != "A one-page card" ||
		!strings.HasSuffix(card["url"].(string), "/marketplace/"+lid) || card["owner"].(map[string]any)["id"] != seller.ID {
		t.Fatalf("listing card: %v", card)
	}
	l := buyer.Post("/v1/share/links", map[string]any{"target_type": "listing", "target_id": lid}).Expect(http.StatusCreated).Map()
	if !strings.HasSuffix(l["canonical_url"].(string), "/marketplace/"+lid) {
		t.Fatalf("listing link: %v", l)
	}
	// Unlisting the listing again (draft) makes the card unavailable for the recipient.
	seller.Patch("/v1/marketplace/listings/"+lid, map[string]any{"status": "draft"}).Expect(http.StatusOK)
	var page struct {
		Items []map[string]any `json:"items"`
	}
	friend.Get("/v1/conversations/" + msg["conversation_id"].(string) + "/messages").Expect(http.StatusOK).JSON(&page)
	if len(page.Items) == 0 || page.Items[0]["share"].(map[string]any)["available"] != false {
		t.Fatalf("draft listing card for the recipient: %v", page.Items)
	}
}
