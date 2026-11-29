// Package bootstrap provides transitional default implementations of cross-module contracts whose owning modules
// were built in later stages (ADR-0502). Each default is installed with kernel.ProvideDefault, so the owning module
// replaces it simply by providing the same interface.
//
// Stage C (A10, integration backlog #6) removed every default that a module now provides — policy.RelationSource,
// users.FriendRequestLookup and moderation.Blocker (social), users.GuestbookLookup and the guestbook.user provisioner
// (guestbook), users.ProfileSiteValidator, media.SiteResolver and the "site" report target (sites), the
// notify.settings provisioner (notify), and the engage.comments / business.commerce / dm.conversations erasers
// (engage / business / dm) — together with policy/pgsource, whose only consumer was this package. What remains:
//
//	contract                 default here (a06.go)                    replaced by
//	dm.ShareTargets          read-only sites/stories/users/listings   share/sites/stories providers
//	notify.FollowerSource    read-only follows ∪ friendships          social
//
// Every SQL statement here touches a table owned by another module; that is the only reason this package exists,
// and its contents should shrink to nothing.
package bootstrap

import "webster/server/internal/kernel"

// ProvideDefaults installs default implementations for contracts no module provided. It runs after the module
// factories and before Wire.
func ProvideDefaults(d *kernel.Deps) {
	provideA06Defaults(d) // a06.go
}
