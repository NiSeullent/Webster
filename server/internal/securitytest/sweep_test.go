package securitytest

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/testkit"
)

// IDORSweep calls EVERY contract operation as Stranger, BlockedByOwner and anonymous, with every path parameter,
// query reference and body reference pointing at the Owner's non-public resources (or at resources of the
// Owner ↔ Friend pair). A 2xx answer is a bypass unless the operation is listed in mayCall (it acts on the caller's
// own state or on public data); any 2xx body is also scanned for leak markers (ids and texts of non-public resources).
func init() { register("IDORSweep", testIDORSweep) }

// mayCall: operations a third party legitimately completes against the Owner (public profile actions, reports).
// Their bodies are still scanned for leak markers.
var mayCall = map[string]bool{
	"getUser": true, "getUserByHandle": true, "listUserSites": true, "listFollowers": true, "listFollowing": true,
	"listFriends": true, "getRelationship": true, "followUser": true, "unfollowUser": true, "blockUser": true,
	"unblockUser": true, "muteUser": true, "unmuteUser": true, "unfriend": true, "sendFriendRequest": true,
	"getUserGuestbook": true, "getGuestbook": true, "listGuestbookEntries": true, "listUserStories": true,
	"listUserCollections": true, "getBusiness": true, "listProducts": true, "listServices": true,
	"getServiceAvailability": true, "getService": true, "createInquiry": true,
	"requestBooking": true, "addCartItem": true, "getShareQr": true, "createReport": true, "createConversation": true,
	"signGuestbook": true, "getOpenGraph": true, "getOpenGraphImage": true,
	// Public listings (scanned for leaks) and the caller's own bookmark state.
	"listCategorySites": true, "listTagSites": true, "getTag": true, "removeBookmark": true,
	"postFeedFeedback": true, // the caller's own feed preference (204 for any id; nothing is revealed)
}

// noOwnerRef: operations that only ever act on the caller's own data (no owner-controlled reference), checked for
// leaks only.
var noOwnerRef = map[string]bool{}

func (w *World) pathParams() map[string]string {
	priv := w.Sites["private"]
	return map[string]string{
		"userId": w.Owner.ID, "handle": w.Owner.Handle,
		"siteId": priv.SiteID, "buildId": priv.BuildID, "versionId": priv.VersionID, "filePath": "main.wview",
		"formId": "contact", "suggestionId": "aig_00000000000000000000000000", "submissionId": "frm_00000000000000000000000000",
		"commentId": w.CommentOnFollowers, "conversationId": w.Conversation, "messageId": w.Message,
		"messageRequestId": "mrq_00000000000000000000000000",
		"guestbookId":      w.Guestbook, "entryId": w.EntryPrivate, "storyId": w.StoryFriends,
		"collectionId": w.CollectionPriv, "targetType": "site", "targetId": priv.SiteID, "assetId": w.AssetPrivate,
		"notificationId": w.Notification, "exportId": w.Export, "sessionId": w.Owner.SessionID, "deviceId": w.Device,
		"friendRequestId": w.FriendRequest, "code": w.ShareCodePrivate, "reportId": w.Report, "actionId": w.Action,
		"role": "admin", "businessId": w.Business, "productId": w.ProductDraft, "serviceId": w.Service,
		"orderId": w.Order, "paymentId": w.Payment, "bookingId": w.Booking, "inquiryId": w.Inquiry, "cartId": w.Cart,
		"itemId": w.CartItem, "listingId": w.ListingHidden, "reviewId": w.Review,
		"acquisitionId": w.Acquisition, "provider": "fake", "tag": "secret", "category": "personal",
	}
}

// idByPrefix: body/query references by id prefix (pattern-constrained strings in request schemas).
func (w *World) idByPrefix() map[string]string {
	priv := w.Sites["private"]
	return map[string]string{
		"usr_": w.Owner.ID, "sit_": priv.SiteID, "bld_": priv.BuildID, "ver_": priv.VersionID, "sto_": w.StoryFriends,
		"cmt_": w.CommentOnFollowers, "cnv_": w.Conversation, "msg_": w.Message, "gbk_": w.Guestbook,
		"gbe_": w.EntryPrivate, "col_": w.CollectionPriv, "ast_": w.AssetPrivate, "ntf_": w.Notification,
		"biz_": w.Business, "prd_": w.ProductDraft, "svc_": w.Service, "ord_": w.Order, "pay_": w.Payment,
		"bkr_": w.Booking, "inq_": w.Inquiry, "crt_": w.Cart, "rpt_": w.Report, "mda_": w.Action, "exp_": w.Export,
		"frq_": w.FriendRequest, "dev_": w.Device, "ses_": w.Owner.SessionID,
		"lst_": w.ListingHidden, "rev_": w.Review, "acq_": w.Acquisition,
	}
}

// leakMarkers are ids and texts no third party may ever receive.
func (w *World) leakMarkers() []string {
	out := []string{"Secret followers", "Secret friends", "Secret private", "our secret", "for your eyes only",
		"awaiting approval", "secret comment", "Secret list", "Secret draft product", "Secret buyer", "Secret street",
		"secret note", "Secret inquiry", "private question", w.Sites["followers"].SiteID, w.Sites["friends"].SiteID,
		w.Sites["private"].SiteID, w.Sites["removed"].SiteID, w.Sites["deleted"].SiteID, w.Draft, w.StoryFriends,
		w.StoryExpired, w.EntryPrivate, w.EntryPending, w.CollectionPriv, w.AssetPrivate, w.Conversation, w.Message,
		w.CommentOnFollowers, w.Order, w.Payment, w.Booking, w.Inquiry, w.Cart, w.ProductDraft, w.Export,
		w.Notification, w.Owner.SessionID, w.Device, w.ShareCodePrivate, w.Owner.Email,
		"Secret hidden listing", "Secret draft listing", "Secret review text", "Secret closed shop", "Secret closed product",
		w.ListingHidden, w.ListingDraft, w.Acquisition, w.Review, w.ClosedBusiness, w.ClosedProduct}
	return out
}

var idemSeq atomic.Int64

var paramRe = regexp.MustCompile(`\{([A-Za-z0-9_]+)\}`)
var prefixRe = regexp.MustCompile(`^\^?\(?([a-z]{3}_)`)

// sampleValue builds a minimal value satisfying the schema, preferring world references for id patterns.
func sampleValue(s *openapi3.SchemaRef, ids map[string]string, depth int) any {
	if s == nil || s.Value == nil || depth > 6 {
		return nil
	}
	v := s.Value
	if len(v.AllOf) > 0 {
		out := map[string]any{}
		for _, a := range v.AllOf {
			if m, ok := sampleValue(a, ids, depth+1).(map[string]any); ok {
				for k, x := range m {
					out[k] = x
				}
			}
		}
		return out
	}
	if len(v.OneOf) > 0 {
		return sampleValue(v.OneOf[0], ids, depth+1)
	}
	if len(v.AnyOf) > 0 {
		for _, a := range v.AnyOf {
			if a.Value != nil && a.Value.Type != nil && !a.Value.Type.Is("null") {
				return sampleValue(a, ids, depth+1)
			}
		}
	}
	if v.Default != nil {
		return v.Default
	}
	if len(v.Enum) > 0 {
		for _, e := range v.Enum {
			if e != nil {
				return e
			}
		}
	}
	if v.Example != nil {
		return v.Example
	}
	typ := ""
	if v.Type != nil {
		for _, t := range v.Type.Slice() {
			if t != "null" {
				typ = t
				break
			}
		}
	}
	switch typ {
	case "object", "":
		if typ == "" && len(v.Properties) == 0 {
			return nil
		}
		out := map[string]any{}
		for _, k := range v.Required {
			out[k] = sampleValue(v.Properties[k], ids, depth+1)
		}
		return out
	case "array":
		n := int(v.MinItems)
		if n == 0 {
			n = 1
		}
		out := make([]any, 0, n)
		for i := 0; i < n; i++ {
			out = append(out, sampleValue(v.Items, ids, depth+1))
		}
		return out
	case "integer", "number":
		if v.Min != nil {
			return *v.Min + 1
		}
		return 1
	case "boolean":
		return true
	case "string":
		if m := prefixRe.FindStringSubmatch(v.Pattern); m != nil {
			if id, ok := ids[m[1]]; ok {
				return id
			}
			return m[1] + strings.Repeat("0", 26)
		}
		switch v.Format {
		case "date-time":
			return "2030-01-01T10:00:00Z"
		case "date":
			return "2030-01-01"
		case "email":
			return "x@example.test"
		case "uri", "url":
			return "https://example.test/x"
		}
		n := int(v.MinLength)
		if n < 1 {
			n = 1
		}
		return strings.Repeat("x", n)
	}
	return nil
}

// bodyOverrides: hand-written bodies where the generated one would be rejected by validation before authorisation.
func (w *World) bodyOverrides() map[string]any {
	priv := w.Sites["private"]
	return map[string]any{
		"putSiteFile":             map[string]any{"content": "webster 1.0\n"},
		"renameSiteFile":          map[string]any{"from": "main.wview", "to": "x.wview"},
		"publishSite":             map[string]any{"version_id": priv.VersionID, "confirm": true},
		"unpublishSite":           map[string]any{"confirm": true},
		"createStory":             map[string]any{"site_id": priv.SiteID, "version_id": priv.VersionID},
		"createComment":           map[string]any{"target_type": "site", "target_id": priv.SiteID, "body": "x"},
		"react":                   map[string]any{"target_type": "site", "target_id": priv.SiteID, "kind": "like"},
		"createShareLink":         map[string]any{"target_type": "site", "target_id": priv.SiteID},
		"shareViaDm":              map[string]any{"user_ids": []string{w.Stranger.ID}, "target_type": "site", "target_id": priv.SiteID, "client_id": "sweep-share-1"},
		"addCollectionItem":       map[string]any{"target_type": "site", "target_id": w.Sites["public"].SiteID},
		"sendMessage":             map[string]any{"client_id": "sweep-0001", "kind": "text", "body": "x"},
		"markConversationRead":    map[string]any{"message_id": w.Message},
		"addCartItem":             map[string]any{"product_id": w.ProductDraft},
		"checkout":                map[string]any{"business_id": w.Business},
		"updateOrderStatus":       map[string]any{"status": "fulfilled"},
		"updateBooking":           map[string]any{"status": "confirmed"},
		"updateInquiry":           map[string]any{"status": "closed"},
		"updateCartItem":          map[string]any{"quantity": 2},
		"updateGuestbookSettings": map[string]any{"moderation": "open"},
		"signGuestbook":           map[string]any{"body": "sweep"},
		"replyGuestbookEntry":     map[string]any{"body": "x"},
		"editComment":             map[string]any{"body": "x"},
		"updateCollection":        map[string]any{"title": "x"},
		"updateSiteSettings":      map[string]any{"title": "x"},
		"updateProduct":           map[string]any{"title": "x"},
		"updateService":           map[string]any{"title": "x"},
		"updateAsset":             map[string]any{"alt": "x"},
		"updateConversation":      map[string]any{"title": "x"},
		"updateMembership":        map[string]any{"muted": true},
		"addConversationMembers":  map[string]any{"user_ids": []string{w.Stranger.ID}},
		"updateCollectionItem":    map[string]any{"note": "x"},
		"createListing": map[string]any{"kind": "template", "title": "x", "source_site_id": priv.SiteID, "license": "personal",
			"first_version": map[string]any{"source_version_id": priv.VersionID, "version": "1.0.0", "entry": "X"}},
		"createListingVersion":   map[string]any{"source_version_id": priv.VersionID, "version": "1.0.1", "entry": "X"},
		"updateListing":          map[string]any{"title": "x"},
		"updateListingReview":    map[string]any{"body": "x"},
		"createReport":           map[string]any{"target_type": "site", "target_id": priv.SiteID, "reason": "spam"},
		"updateReport":           map[string]any{"status": "triaged"},
		"resolveReport":          map[string]any{"outcome": "dismissed"},
		"createModerationAction": map[string]any{"action": "remove_content", "target_type": "site", "target_id": priv.SiteID, "reason": "x"},
		"submitForm":             map[string]any{"build_id": priv.BuildID, "fields": map[string]any{"email": "x@example.test"}},
		"createConversation":     map[string]any{"kind": "direct", "user_ids": []string{w.Owner.ID}},
		"recordStoryView":        map[string]any{"page_index": 0},
		"decideAiSuggestion":     map[string]any{"decision": "discarded"},
		"saveVersion":            map[string]any{"message": "x"},
		"compileSite":            map[string]any{"wait": false},
		"restoreVersion":         map[string]any{},
		"requestBooking":         map[string]any{"slot": "2030-01-01T10:00:00Z"},
		"createInquiry":          map[string]any{"subject": "x", "body": "y"},
		"postFeedFeedback":       map[string]any{"target_type": "site", "target_id": priv.SiteID, "kind": "not_interested"},
		// Self-scoped writes (the caller's own account): valid bodies, so the answer is conclusive (A10/S1 round 2).
		"updateMyAccount":            map[string]any{"timezone": "Asia/Seoul"},
		"updateMyProfile":            map[string]any{"bio": "sweep"},
		"updatePrivacySettings":      map[string]any{"show_presence": true},
		"updateNotificationSettings": notificationSettings(),
		"upsertMyBusiness":           map[string]any{"name": "Sweep shop", "category": "ceramics"},
	}
}

// notificationSettings is a complete NotificationSettings body (the operation replaces the whole document).
func notificationSettings() map[string]any {
	cats := map[string]any{}
	for _, c := range []string{"social", "engagement", "guestbook", "messages", "commerce", "marketplace", "system"} {
		cats[c] = map[string]any{"in_app": true, "push": true, "email": false}
	}
	return map[string]any{"push_enabled": true, "email_enabled": false, "quiet_hours": nil, "categories": cats}
}

// denialAnswers: the documented "not visible to you" answer of operations whose contract has no 404 for the
// referenced resource (the reference lives in the body or query). Such an answer is a conclusive denial, not a
// validation failure before authorisation: the same answer as for an unknown id (ExistenceOracle, ADR-0821/0822).
var denialAnswers = map[string]struct {
	status int
	needle string
}{
	"addCartItem":   {http.StatusBadRequest, "Unknown product."},                     // the Owner's draft product
	"getShareQr":    {http.StatusBadRequest, "Unknown target."},                      // invisible ≡ unknown target
	"shareViaDm":    {http.StatusUnprocessableEntity, "cannot be shared"},            // invisible ≡ unknown target
	"setMyAvatar":   {http.StatusUnprocessableEntity, "must be one of your uploads"}, // another account's asset
	"checkout":      {http.StatusUnprocessableEntity, "cart for this business is empty"},
	"createProduct": {http.StatusUnprocessableEntity, "Set up your business profile first."}, // caller has none
	"createService": {http.StatusUnprocessableEntity, "Set up your business profile first."},
}

type sweepResult struct {
	op, actor, path string
	status          int
	code            string
}

func (w *World) callOp(t *testing.T, c *testkit.Client, op *httpx.Operation) (*testkit.Response, string, bool) {
	t.Helper()
	pp := w.pathParams()
	for k, v := range w.paramOverride {
		pp[k] = v
	}
	missing := false
	path := paramRe.ReplaceAllStringFunc(op.Path, func(m string) string {
		name := m[1 : len(m)-1]
		v, ok := pp[name]
		if !ok {
			missing = true
		}
		return url.PathEscape(v)
	})
	if missing {
		return nil, path, false
	}
	// Query references: target_type/target_id, site_id, user_id, … point at the owner's private resources.
	kop, _ := op.Kin()
	q := url.Values{}
	ids := w.idByPrefix()
	for _, p := range kop.Parameters {
		if p.Value == nil || p.Value.In != "query" {
			continue
		}
		if !p.Value.Required && !strings.HasSuffix(p.Value.Name, "_id") && p.Value.Name != "target_type" && p.Value.Name != "path" &&
			p.Value.Name != "handle" && p.Value.Name != "q" {
			continue
		}
		switch p.Value.Name {
		case "target_type":
			q.Set("target_type", "site")
		case "target_id":
			q.Set("target_id", w.Sites["private"].SiteID)
		case "path":
			q.Set("path", "/s/"+w.Sites["private"].SiteID)
		case "handle":
			q.Set("handle", w.Owner.Handle)
		case "q":
			q.Set("q", "Secret")
		case "from":
			q.Set("from", "2030-01-01T00:00:00Z")
		case "to":
			q.Set("to", "2030-01-02T00:00:00Z")
		default:
			if s, ok := sampleValue(p.Value.Schema, ids, 0).(string); ok {
				q.Set(p.Value.Name, s)
			}
		}
	}
	if op.ID == "getShareQr" {
		q = url.Values{"target_type": {"page"}, "target_id": {w.Sites["private"].Pages[0]["id"].(string)}}
	}
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	var body any
	if op.HasBody && !op.Multipart {
		if b, ok := w.bodyOverrides()[op.ID]; ok {
			body = b
		} else if kop.RequestBody != nil && kop.RequestBody.Value != nil {
			if mt := kop.RequestBody.Value.Content.Get("application/json"); mt != nil {
				body = sampleValue(mt.Schema, ids, 0)
			}
			if body == nil {
				body = map[string]any{}
			}
		}
	}
	bj, _ := json.Marshal(body)
	w.lastBody = string(bj)
	cl := c.NoValidate().WithHeader("Idempotency-Key", fmt.Sprintf("sweep-%s-%d", op.ID, idemSeq.Add(1)))
	if op.Multipart {
		return cl.Upload(path, map[string]string{"purpose": "message"}, "p.png", pngBytes()), path, true
	}
	return cl.Do(op.Method, path, body), path, true
}

func testIDORSweep(t *testing.T, w *World) {
	spec, err := testkit.Spec()
	if err != nil {
		t.Fatal(err)
	}
	markers := w.leakMarkers()
	actors := []actor{{"stranger", w.Stranger.Client, w.Stranger.ID}, {"blocked_by_owner", w.BlockedByOwner.Client, w.BlockedByOwner.ID},
		{"anonymous", w.Anon, ""}}
	destructive := map[string]bool{"logout": true, "revokeOtherSessions": true, "requestAccountDeletion": true,
		"changePassword": true, "revokeSession": true}
	var inconclusive []string
	var skipped []string
	denied := 0
	for _, id := range spec.OperationIDs() {
		op, _ := spec.Operation(id)
		if destructive[id] || id == "openRealtime" || id == "register" || id == "login" || id == "paymentWebhook" {
			skipped = append(skipped, id)
			continue
		}
		for _, a := range actors {
			if a.Name == "anonymous" && op.AuthRequired() {
				continue // the router answers 401 before the handler (httpx.Router.wrap); covered by AuthGate
			}
			r, path, ok := w.callOp(t, a.C, op)
			reqText := path + " " + w.lastBody
			if !ok {
				skipped = append(skipped, id)
				break
			}
			ok2xx := r.Status >= 200 && r.Status < 400
			if ok2xx && !mayCall[id] && !noOwnerRef[id] && !selfScoped(op) {
				t.Errorf("IDOR: %s as %s → %d (%s %s): %s", id, a.Name, r.Status, op.Method, path, trunc(r.Body))
			}
			if m := contains(r.Body, markers...); m != "" && !strings.Contains(reqText, m) {
				t.Errorf("LEAK: %s as %s → %d (%s %s) contains %q: %s", id, a.Name, r.Status, op.Method, path, m, trunc(r.Body))
			}
			if r.Status == http.StatusBadRequest || r.Status == http.StatusUnprocessableEntity {
				if d, ok := denialAnswers[id]; ok && r.Status == d.status && strings.Contains(string(r.Body), d.needle) {
					denied++
					continue
				}
				inconclusive = append(inconclusive, id+"/"+a.Name+" "+fmtStatus(r)+" "+path+" "+trunc(r.Body))
			}
		}
	}
	sort.Strings(inconclusive)
	t.Logf("documented denial answers (body/query references): %d", denied)
	t.Logf("validation-rejected before authz (inconclusive, reviewed by hand): %d\n%s", len(inconclusive), strings.Join(inconclusive, "\n"))
	if len(inconclusive) > 0 {
		// Every operation must reach its authorisation decision in the sweep: add a body override or a documented
		// denial answer for a new one rather than letting it pass unexamined.
		t.Errorf("%d sweep calls were rejected by validation before authorisation", len(inconclusive))
	}
	t.Logf("skipped: %v", skipped)
}

// selfScoped: operations without path parameters act on the caller (/me/…, lists of the caller's own state), unless
// their body or query references another account's resource (then mayCall decides).
func selfScoped(op *httpx.Operation) bool {
	if strings.Contains(op.Path, "{") {
		return false
	}
	switch op.ID {
	// Body/query references to the owner's resources: must be denied for a third party.
	case "createStory", "createComment", "react", "createShareLink", "shareViaDm", "checkout", "submitForm",
		"createModerationAction", "publishSite", "listComments", "getReactionSummary", "listReactors", "resolveSite",
		"getShareQr", "postFeedFeedback":
		return false
	}
	return true
}

func trunc(b []byte) string {
	if len(b) > 400 {
		return string(b[:400]) + "…"
	}
	return string(b)
}
