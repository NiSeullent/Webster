// Package ids generates prefixed ULID identifiers (data-model.md §2, ADR-0301).
package ids

import (
	"crypto/rand"
	"crypto/sha256"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/oklog/ulid/v2"
)

// Prefixes (shared + server-only).
const (
	User           = "usr_"
	Site           = "sit_"
	Page           = "pag_"
	Story          = "sto_"
	Version        = "ver_"
	Build          = "bld_"
	Asset          = "ast_"
	Comment        = "cmt_"
	Message        = "msg_"
	Conversation   = "cnv_"
	Guestbook      = "gbk_"
	GuestbookEntry = "gbe_"
	Notification   = "ntf_"
	Collection     = "col_"
	Business       = "biz_"
	Product        = "prd_"
	Service        = "svc_"
	Listing        = "lst_"
	Report         = "rpt_"
	Session        = "ses_"
	Device         = "dev_"
	FriendRequest  = "frq_"
	Publication    = "pub_"
	FormSubmission = "frm_"
	MessageRequest = "mrq_"
	ProductVariant = "prv_"
	Inquiry        = "inq_"
	Booking        = "bkr_"
	Cart           = "crt_"
	Order          = "ord_"
	Payment        = "pay_"
	ListingVersion = "lsv_"
	Acquisition    = "acq_"
	Review         = "rev_"
	Moderation     = "mda_"
	Export         = "exp_"
	Deletion       = "del_"
	Event          = "evt_"
	Request        = "req_" // request ids (logs only, never stored as keys)
)

var (
	mu      sync.Mutex
	entropy = ulid.Monotonic(rand.Reader, 0)
	shape   = regexp.MustCompile(`^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$`)
)

// New returns prefix + a monotonic ULID for the current time.
func New(prefix string) string { return NewAt(prefix, time.Now()) }

// NewAt returns prefix + a monotonic ULID with the given timestamp.
func NewAt(prefix string, t time.Time) string {
	mu.Lock()
	id := ulid.MustNew(ulid.Timestamp(t), entropy)
	mu.Unlock()
	return prefix + id.String()
}

// Deterministic returns prefix + a ULID whose time part is t and whose entropy is derived from key. The scheduler uses
// it so that two instances publishing the same due job produce the same event id (realtime.md §13).
func Deterministic(prefix string, t time.Time, key string) string {
	sum := sha256.Sum256([]byte(key))
	var id ulid.ULID
	_ = id.SetTime(ulid.Timestamp(t))
	_ = id.SetEntropy(sum[:10])
	return prefix + id.String()
}

// Valid reports whether id has the prefix followed by a 26-character uppercase Crockford ULID.
func Valid(id, prefix string) bool {
	return strings.HasPrefix(id, prefix) && len(id) == len(prefix)+26 && shape.MatchString(id)
}

// Time extracts the timestamp of an id ("" or invalid → zero time).
func Time(id string) time.Time {
	i := strings.IndexByte(id, '_')
	if i < 0 {
		return time.Time{}
	}
	u, err := ulid.ParseStrict(id[i+1:])
	if err != nil {
		return time.Time{}
	}
	return ulid.Time(u.Time())
}
