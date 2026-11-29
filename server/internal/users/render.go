package users

import (
	"context"
	"time"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// Counts is the OpenAPI UserCounts.
type Counts struct {
	Followers int `json:"followers"`
	Following int `json:"following"`
	Friends   int `json:"friends"`
	Sites     int `json:"sites"`
}

// FriendRequestRef is Relationship.friend_request.
type FriendRequestRef struct {
	ID        string `json:"id"`
	Direction string `json:"direction"`
}

// MuteState is the OpenAPI MuteState.
type MuteState struct {
	Stories bool `json:"stories"`
	Sites   bool `json:"sites"`
}

// RelationshipDTO is the OpenAPI Relationship.
type RelationshipDTO struct {
	UserID           string            `json:"user_id"`
	Self             bool              `json:"self"`
	Following        bool              `json:"following"`
	FollowedBy       bool              `json:"followed_by"`
	Friend           bool              `json:"friend"`
	FriendRequest    *FriendRequestRef `json:"friend_request"`
	Blocking         bool              `json:"blocking"`
	Muting           *MuteState        `json:"muting"`
	CanDM            bool              `json:"can_dm"`
	CanFriendRequest bool              `json:"can_friend_request"`
	CanSignGuestbook bool              `json:"can_sign_guestbook"`
	CanComment       bool              `json:"can_comment"`
}

// ProfileDTO is the OpenAPI UserProfile.
type ProfileDTO struct {
	ID             string           `json:"id"`
	Handle         string           `json:"handle"`
	DisplayName    string           `json:"display_name"`
	Avatar         *types.AssetRef  `json:"avatar"`
	Verified       bool             `json:"verified"`
	Bio            string           `json:"bio"`
	Pronouns       *string          `json:"pronouns"`
	Location       *string          `json:"location"`
	Links          []Link           `json:"links"`
	Cover          *types.AssetRef  `json:"cover"`
	ProfileSiteID  *string          `json:"profile_site_id"`
	GuestbookID    string           `json:"guestbook_id"`
	BusinessID     *string          `json:"business_id"`
	Counts         *Counts          `json:"counts"`
	HasActiveStory bool             `json:"has_active_story"`
	CreatedAt      time.Time        `json:"created_at"`
	Relationship   *RelationshipDTO `json:"relationship"`
	RedirectedFrom *string          `json:"redirected_from"`
	Restricted     bool             `json:"restricted"`
}

// MeDTO is the OpenAPI Me (profile plus account fields).
type MeDTO struct {
	ProfileDTO
	Email          string     `json:"email"`
	EmailVerified  bool       `json:"email_verified"`
	Locale         string     `json:"locale"`
	Timezone       string     `json:"timezone"`
	Status         string     `json:"status"`
	SuspendedUntil *time.Time `json:"suspended_until"`
	Roles          []string   `json:"roles"`
}

// Profile implements Profiles: the profile of id as seen by v (404 when blocked or the owner is inactive).
func (m *Module) Profile(ctx context.Context, v types.Viewer, id, redirectedFrom string) (ProfileDTO, error) {
	access, err := m.d.Policy.CanViewProfile(ctx, v, id)
	if err != nil {
		return ProfileDTO{}, err
	}
	if access == policy.ProfileNone {
		return ProfileDTO{}, httpx.ErrNotFound()
	}
	u, err := m.Get(ctx, id)
	if err != nil {
		return ProfileDTO{}, err
	}
	return m.render(ctx, v, u, access, redirectedFrom)
}

// Me implements Profiles.
func (m *Module) Me(ctx context.Context, v types.Viewer) (MeDTO, error) {
	u, err := m.Get(ctx, v.UserID)
	if err != nil {
		return MeDTO{}, err
	}
	p, err := m.render(ctx, v, u, policy.ProfileFull, "")
	if err != nil {
		return MeDTO{}, err
	}
	p.Relationship = nil
	roles := v.Roles
	if roles == nil {
		roles = []string{}
	}
	return MeDTO{ProfileDTO: p, Email: u.Email, EmailVerified: u.EmailVerified, Locale: u.Locale, Timezone: u.Timezone,
		Status: string(u.Status), SuspendedUntil: u.SuspendedUntil, Roles: roles}, nil
}

func (m *Module) render(ctx context.Context, v types.Viewer, u User, access policy.ProfileAccess, redirectedFrom string) (ProfileDTO, error) {
	p := ProfileDTO{ID: u.ID, Handle: u.Handle, DisplayName: u.DisplayName, Verified: u.Verified, Links: []Link{},
		CreatedAt: u.CreatedAt, Restricted: access != policy.ProfileFull}
	if redirectedFrom != "" {
		p.RedirectedFrom = &redirectedFrom
	}
	var assetIDs []string
	if u.AvatarAssetID != nil {
		assetIDs = append(assetIDs, *u.AvatarAssetID)
	}
	if access == policy.ProfileFull && u.CoverAssetID != nil {
		assetIDs = append(assetIDs, *u.CoverAssetID)
	}
	refs, err := m.media.Refs(ctx, assetIDs, v)
	if err != nil {
		return p, err
	}
	if u.AvatarAssetID != nil {
		if r, ok := refs[*u.AvatarAssetID]; ok {
			p.Avatar = &r
		}
	}
	gb, ok, err := m.guestbooks.UserGuestbook(ctx, u.ID)
	if err != nil {
		return p, err
	}
	if ok {
		p.GuestbookID = gb.ID
	}

	if access == policy.ProfileFull {
		p.Bio, p.Pronouns, p.Location = u.Bio, u.Pronouns, u.Location
		if u.Links != nil {
			p.Links = u.Links
		}
		if u.CoverAssetID != nil {
			if r, ok := refs[*u.CoverAssetID]; ok {
				p.Cover = &r
			}
		}
		p.ProfileSiteID = u.ProfileSiteID
		biz, err := m.business.BusinessIDOf(ctx, u.ID)
		if err != nil {
			return p, err
		}
		if biz != "" {
			p.BusinessID = &biz
		}
		lists, err := m.d.Policy.CanViewFollowLists(ctx, v, u.ID)
		if err != nil {
			return p, err
		}
		if lists.Allowed {
			p.Counts = &Counts{Followers: u.FollowerCount, Following: u.FollowingCount, Friends: u.FriendCount, Sites: u.SiteCount}
		}
		if p.HasActiveStory, err = m.stories.HasActiveStory(ctx, v, u.ID); err != nil {
			return p, err
		}
	}
	if !v.Anonymous() {
		rel, err := m.relationship(ctx, v, u.ID, gb, ok)
		if err != nil {
			return p, err
		}
		p.Relationship = rel
	}
	return p, nil
}

func (m *Module) relationship(ctx context.Context, v types.Viewer, ownerID string, gb policy.GuestbookRef, hasGB bool) (*RelationshipDTO, error) {
	rel, err := m.d.Policy.Relation(ctx, v.UserID, ownerID)
	if err != nil {
		return nil, err
	}
	out := &RelationshipDTO{UserID: ownerID, Self: rel.Self, Following: rel.Following, FollowedBy: rel.FollowedBy,
		Friend: rel.Friend, Blocking: rel.Blocking}
	if rel.Self {
		out.CanSignGuestbook, out.CanComment = true, true
		return out, nil
	}
	if rel.MuteSites || rel.MuteStories {
		out.Muting = &MuteState{Stories: rel.MuteStories, Sites: rel.MuteSites}
	}
	frID, dir, err := m.friendRequests.PendingFriendRequest(ctx, v.UserID, ownerID)
	if err != nil {
		return nil, err
	}
	if frID != "" {
		out.FriendRequest = &FriendRequestRef{ID: frID, Direction: dir}
	}
	mode, derr := m.d.Policy.CanDM(ctx, v.UserID, ownerID, false)
	if derr != nil && httpx.AsError(derr) == nil {
		return nil, derr
	}
	out.CanDM = mode != policy.DMDeny
	fr, err := m.d.Policy.CanFriendRequest(ctx, v, ownerID)
	if err != nil {
		return nil, err
	}
	out.CanFriendRequest = fr.Allowed && !rel.Friend && frID == ""
	if hasGB {
		g, err := m.d.Policy.CanSignGuestbook(ctx, v, gb, false)
		if err != nil {
			return nil, err
		}
		out.CanSignGuestbook = g.Allowed
	}
	cc, err := m.d.Policy.CanComment(ctx, v, policy.TargetRef{Type: "site", Site: policy.SiteRef{OwnerID: ownerID,
		Visibility: "public", State: "published", CommentsEnabled: true, ReactionsEnabled: true}})
	if err != nil {
		return nil, err
	}
	out.CanComment = cc.Allowed
	return out, nil
}
