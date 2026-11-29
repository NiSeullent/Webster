package securitytest

import (
	"regexp"
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

// ExistenceOracle: for every operation keyed by the id of a resource the caller may not see, the answer must be
// the same as for an id that does not exist (D-5.2/D-5.3: "not visible" = not found; ADR-0300 §4). A 403 for an
// existing private resource next to a 404 for a missing one tells a stranger the resource exists.
func init() { register("ExistenceOracle", testExistenceOracle) }

var anyID = regexp.MustCompile(`^([a-z]{3}_)[0-9A-HJKMNP-TV-Z]{26}$`)

// publicParams point at resources the stranger may legitimately see (the owner's profile, guestbook, business and
// active service), or are not ids; faking them would compare two different questions.
var publicParams = map[string]bool{"userId": true, "handle": true, "guestbookId": true, "businessId": true,
	"serviceId": true, "provider": true, "tag": true, "category": true, "role": true, "formId": true, "filePath": true,
	"targetType": true}

func testExistenceOracle(t *testing.T, w *World) {
	spec, _ := testkit.Spec()
	for _, id := range spec.OperationIDs() {
		op, _ := spec.Operation(id)
		names := paramRe.FindAllStringSubmatch(op.Path, -1)
		fake := map[string]string{}
		pp := w.pathParams()
		for _, n := range names {
			name := n[1]
			if publicParams[name] {
				continue
			}
			if m := anyID.FindStringSubmatch(pp[name]); m != nil {
				fake[name] = m[1] + strings.Repeat("0", 26)
			} else if name == "code" {
				fake[name] = "Zz9Zz9Zz"
			}
		}
		if len(fake) == 0 {
			continue
		}
		for _, a := range []actor{{"stranger", w.Stranger.Client, w.Stranger.ID}, {"blocked_by_owner", w.BlockedByOwner.Client, ""}} {
			w.paramOverride = nil
			real, path, ok := w.callOp(t, a.C, op)
			if !ok {
				continue
			}
			w.paramOverride = fake
			miss, fpath, _ := w.callOp(t, a.C, op)
			w.paramOverride = nil
			if real.Status != miss.Status || real.Code() != miss.Code() {
				t.Errorf("existence oracle: %s as %s: %s for %s but %s for a missing id (%s)", id, a.Name, fmtStatus(real), path,
					fmtStatus(miss), fpath)
			}
		}
	}
}
