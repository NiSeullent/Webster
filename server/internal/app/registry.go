package app

import (
	"webster/server/internal/auth"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/moderation"
	"webster/server/internal/privacy"
	"webster/server/internal/users"
	// Stage-B agents: add your module import inside your own block below (keep the blocks separate so parallel
	// branches merge without conflicts).
	// --- A05 imports ---
	"webster/server/internal/engage"
	"webster/server/internal/explore"
	"webster/server/internal/feed"
	"webster/server/internal/social"
	"webster/server/internal/stories"
	// --- end A05 imports ---
	// --- A06 imports ---
	"webster/server/internal/dm"
	"webster/server/internal/guestbook"
	"webster/server/internal/notify"
	"webster/server/internal/realtime"
	// --- end A06 imports ---
	// --- A07 imports ---
	"webster/server/internal/ai"
	"webster/server/internal/compile"
	"webster/server/internal/sites"
	// --- end A07 imports ---
	// --- A08 imports ---
	"webster/server/internal/share"
	// --- end A08 imports ---
	// --- A09 imports ---
	"webster/server/internal/business"
	"webster/server/internal/marketplace"
	// --- end A09 imports ---
)

// Factories is the module registry: every module of the monolith, in construction/wiring order. Add ONE line per
// module, inside your agent's block. Order matters only for hooks (provisioners, erasers and exporters run in
// registration order) — dependencies are resolved by type in Wire, so any order works for interfaces.
var Factories = []kernel.Factory{
	// --- A04 (core) ---
	users.New,
	auth.New,
	media.New,
	privacy.New,
	moderation.New,
	// --- end A04 ---

	// --- A05 (social, feed, explore, stories, engage) ---
	social.New,
	feed.New,
	stories.New,
	engage.New,
	explore.New,
	// --- end A05 ---

	// --- A06 (dm, realtime, notify, guestbook) ---
	dm.New,
	notify.New,
	guestbook.New,
	realtime.New,
	// --- end A06 ---

	// --- A07 (sites, compile) ---
	sites.New,
	compile.New,
	ai.New,
	// --- end A07 ---

	// --- A08 (share, public, well-known) ---
	share.New,
	// --- end A08 ---

	// --- A09 (business, marketplace) ---
	business.New,
	marketplace.New,
	// --- end A09 ---
}
