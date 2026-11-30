package users

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/adapters/push"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/search"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// HandleChangeInterval limits handle changes (D-2.6).
const HandleChangeInterval = 14 * 24 * time.Hour

// HandleReservation keeps a released handle for its former owner (D-2.6).
const HandleReservation = 30 * 24 * time.Hour

// Module implements users.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	media          media.Reader
	guestbooks     GuestbookLookup
	business       BusinessLookup
	stories        StoryLookup
	friendRequests FriendRequestLookup
	profileSites   ProfileSiteValidator
}

var (
	_ Reader                 = (*Module)(nil)
	_ Writer                 = (*Module)(nil)
	_ Profiles               = (*Module)(nil)
	_ policy.UserStateSource = (*Module)(nil)
)

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("users")}
	kernel.Provide[Reader](d.Registry, "users", m)
	kernel.Provide[Writer](d.Registry, "users", m)
	kernel.Provide[Profiles](d.Registry, "users", m)
	kernel.Provide[policy.UserStateSource](d.Registry, "users", m)
	kernel.Provide[push.DeviceDisabler](d.Registry, "users", m)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "account", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "users" }

type noBusiness struct{}

func (noBusiness) BusinessIDOf(context.Context, string) (string, error) { return "", nil }

type noStories struct{}

func (noStories) HasActiveStory(context.Context, types.Viewer, string) (bool, error) {
	return false, nil
}

// Wire resolves the lookups other modules (or bootstrap defaults) provide.
func (m *Module) Wire(d *kernel.Deps) error {
	var err error
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	if m.guestbooks, err = kernel.MustLookup[GuestbookLookup](d.Registry); err != nil {
		return err
	}
	if m.friendRequests, err = kernel.MustLookup[FriendRequestLookup](d.Registry); err != nil {
		return err
	}
	if m.profileSites, err = kernel.MustLookup[ProfileSiteValidator](d.Registry); err != nil {
		return err
	}
	m.business = kernel.LookupOr[BusinessLookup](d.Registry, noBusiness{})
	m.stories = kernel.LookupOr[StoryLookup](d.Registry, noStories{})
	if d.Search != nil {
		d.Search.RegisterFallback("user", m.searchFallback)
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("getUser", m.getUser)
	r.Handle("getUserByHandle", m.getUserByHandle)
	r.Handle("updateMyProfile", m.updateProfile)
	r.Handle("updateMyAccount", m.updateAccount)
	r.Handle("setMyAvatar", m.setAvatar)
	r.Handle("removeMyAvatar", m.removeAvatar)
	r.Handle("registerDevice", m.registerDevice)
	r.Handle("unregisterDevice", m.unregisterDevice)
}

// ---------------------------------------------------------------------------------------------------------------
// Store / Reader
// ---------------------------------------------------------------------------------------------------------------

const userCols = `u.id, u.handle, u.email::text, u.email_verified_at IS NOT NULL, u.status, u.suspended_until, u.locale,
	u.timezone, u.handle_changed_at, u.created_at, p.display_name, p.bio, p.pronouns, p.location, p.links,
	p.avatar_asset_id, p.cover_asset_id, p.profile_site_id, p.follower_count, p.following_count, p.friend_count,
	p.site_count, p.verified`

func scanUser(row pgx.Row) (User, error) {
	var u User
	var links []byte
	var status string
	err := row.Scan(&u.ID, &u.Handle, &u.Email, &u.EmailVerified, &status, &u.SuspendedUntil, &u.Locale, &u.Timezone,
		&u.HandleChangedAt, &u.CreatedAt, &u.DisplayName, &u.Bio, &u.Pronouns, &u.Location, &links, &u.AvatarAssetID,
		&u.CoverAssetID, &u.ProfileSiteID, &u.FollowerCount, &u.FollowingCount, &u.FriendCount, &u.SiteCount, &u.Verified)
	if err != nil {
		return u, err
	}
	u.Status = Status(status)
	u.CreatedAt = u.CreatedAt.UTC()
	if len(links) > 0 {
		_ = json.Unmarshal(links, &u.Links)
	}
	return u, nil
}

// Get implements Reader.
func (m *Module) Get(ctx context.Context, id string) (User, error) {
	u, err := scanUser(m.d.DB.Pool.QueryRow(ctx, `SELECT `+userCols+` FROM users u JOIN profiles p ON p.user_id = u.id
		WHERE u.id = $1`, id))
	if db.IsNoRows(err) {
		return User{}, httpx.ErrNotFound()
	}
	return u, err
}

// Summaries implements Reader.
func (m *Module) Summaries(ctx context.Context, idList []string) (map[string]Summary, error) {
	out := map[string]Summary{}
	if len(idList) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT u.id, u.handle, p.display_name, COALESCE(p.avatar_asset_id, ''), p.verified
		FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.id = ANY($1)`, idList)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var s Summary
		if err := rows.Scan(&s.ID, &s.Handle, &s.DisplayName, &s.AvatarID, &s.Verified); err != nil {
			return nil, err
		}
		out[s.ID] = s
	}
	return out, rows.Err()
}

// SummaryDTOs implements Reader.
func (m *Module) SummaryDTOs(ctx context.Context, idList []string, v types.Viewer) (map[string]types.UserSummary, error) {
	sums, err := m.Summaries(ctx, idList)
	if err != nil {
		return nil, err
	}
	var avatars []string
	for _, s := range sums {
		if s.AvatarID != "" {
			avatars = append(avatars, s.AvatarID)
		}
	}
	refs, err := m.media.Refs(ctx, avatars, v)
	if err != nil {
		return nil, err
	}
	out := make(map[string]types.UserSummary, len(sums))
	for id, s := range sums {
		dto := types.UserSummary{ID: s.ID, Handle: s.Handle, DisplayName: s.DisplayName, Verified: s.Verified}
		if r, ok := refs[s.AvatarID]; ok {
			dto.Avatar = &r
		}
		out[id] = dto
	}
	return out, nil
}

// ResolveHandle implements Reader: current handles first, then handle history (redirect).
func (m *Module) ResolveHandle(ctx context.Context, handle string) (string, string, error) {
	handle = strings.ToLower(handle)
	var id string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT id FROM users WHERE handle = $1`, handle).Scan(&id)
	if err == nil {
		return id, "", nil
	}
	if !db.IsNoRows(err) {
		return "", "", err
	}
	err = m.d.DB.Pool.QueryRow(ctx, `SELECT user_id FROM handle_history WHERE handle = $1`, handle).Scan(&id)
	if db.IsNoRows(err) {
		return "", "", httpx.ErrNotFound()
	}
	if err != nil {
		return "", "", err
	}
	return id, handle, nil
}

// Status implements Reader and policy.UserStateSource ("" for unknown users).
func (m *Module) Status(ctx context.Context, id string) (string, error) {
	var s string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT status FROM users WHERE id = $1`, id).Scan(&s)
	if db.IsNoRows(err) {
		return "", nil
	}
	return s, err
}

// Statuses implements policy.UserStatesSource.
func (m *Module) Statuses(ctx context.Context, idList []string) (map[string]string, error) {
	out := map[string]string{}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, status FROM users WHERE id = ANY($1)`, idList)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, s string
		if err := rows.Scan(&id, &s); err != nil {
			return nil, err
		}
		out[id] = s
	}
	return out, rows.Err()
}

// Devices implements Reader (enabled devices only).
func (m *Module) Devices(ctx context.Context, id string) ([]Device, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, user_id, platform, push_provider, push_token, app_version, locale,
		created_at, last_seen_at FROM devices WHERE user_id = $1 AND disabled_at IS NULL ORDER BY last_seen_at DESC`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Device
	for rows.Next() {
		var d Device
		if err := rows.Scan(&d.ID, &d.UserID, &d.Platform, &d.Provider, &d.Token, &d.AppVersion, &d.Locale, &d.CreatedAt,
			&d.LastSeenAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// DisableDevice implements push.DeviceDisabler: the push provider reported the token as unregistered (the app was
// uninstalled), so the device stops receiving pushes until it registers again (registerDevice clears disabled_at).
func (m *Module) DisableDevice(ctx context.Context, deviceID string) error {
	_, err := m.d.DB.Pool.Exec(ctx, `UPDATE devices SET disabled_at = now() WHERE id = $1 AND disabled_at IS NULL`, deviceID)
	return err
}

// ---------------------------------------------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------------------------------------------

// reservedHandles cannot be registered (routes, staff impersonation).
var reservedHandles = map[string]bool{"admin": true, "administrator": true, "api": true, "app": true, "help": true,
	"support": true, "root": true, "system": true, "webster": true, "www": true, "mod": true, "moderator": true,
	"staff": true, "security": true, "settings": true, "studio": true, "explore": true, "feed": true, "login": true,
	"logout": true, "signup": true, "register": true, "me": true, "null": true, "undefined": true}

var handleShape = regexp.MustCompile(`^[a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_]$`)

// ValidHandle checks D-2.6 (shape, no "..", not reserved).
func ValidHandle(h string) error {
	if !handleShape.MatchString(h) || strings.Contains(h, "..") {
		return httpx.ErrInvalidField("/handle", "pattern", "Handles are 3–30 characters of a–z, 0–9, _ and . (no leading, trailing or double dots).")
	}
	if reservedHandles[h] {
		return httpx.ErrInvalidField("/handle", "reserved", "This handle is reserved.")
	}
	return nil
}

// handleAvailable checks current handles and reserved history (tx must hold appropriate locks).
func handleAvailable(ctx context.Context, q db.Querier, handle, forUser string) error {
	var owner string
	err := q.QueryRow(ctx, `SELECT id FROM users WHERE handle = $1`, handle).Scan(&owner)
	if err == nil && owner != forUser {
		return httpx.NewError(http.StatusConflict, "handle_taken", "This handle is taken.")
	}
	if err != nil && !db.IsNoRows(err) {
		return err
	}
	var histUser string
	var reservedUntil time.Time
	err = q.QueryRow(ctx, `SELECT user_id, reserved_until FROM handle_history WHERE handle = $1 FOR UPDATE`, handle).
		Scan(&histUser, &reservedUntil)
	if db.IsNoRows(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if histUser != forUser && time.Now().Before(reservedUntil) {
		return httpx.NewError(http.StatusConflict, "handle_taken", "This handle is reserved by its previous owner.")
	}
	// Claiming a released handle (or one's own old handle) ends its redirect.
	_, err = q.Exec(ctx, `DELETE FROM handle_history WHERE handle = $1`, handle)
	return err
}

// Create implements Writer.
func (m *Module) Create(ctx context.Context, tx db.Querier, in CreateUser) (string, error) {
	in.Handle = strings.ToLower(in.Handle)
	if err := ValidHandle(in.Handle); err != nil {
		return "", err
	}
	if in.Locale == "" {
		in.Locale = "ko-KR"
	}
	if in.Timezone == "" {
		in.Timezone = "Asia/Seoul"
	}
	if _, err := time.LoadLocation(in.Timezone); err != nil {
		return "", httpx.ErrInvalidField("/timezone", "format", "Unknown IANA time zone.")
	}
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('handle:' || $1))`, in.Handle); err != nil {
		return "", err
	}
	id := ids.New(ids.User)
	if err := handleAvailable(ctx, tx, in.Handle, id); err != nil {
		return "", err
	}
	_, err := tx.Exec(ctx, `INSERT INTO users (id, handle, email, locale, timezone) VALUES ($1, $2, $3, $4, $5)`,
		id, in.Handle, strings.TrimSpace(in.Email), in.Locale, in.Timezone)
	if db.IsUnique(err, "users_email_key") {
		return "", httpx.NewError(http.StatusConflict, "email_taken", "An account with this email already exists.")
	}
	if db.IsUnique(err, "users_handle_key") {
		return "", httpx.NewError(http.StatusConflict, "handle_taken", "This handle is taken.")
	}
	if db.PgCode(err) == db.CodeCheckViolation {
		return "", httpx.ErrInvalidField("/email", "format", "Invalid email address.")
	}
	if err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO profiles (user_id, display_name) VALUES ($1, $2)`, id, strings.TrimSpace(in.DisplayName)); err != nil {
		if db.PgCode(err) == db.CodeCheckViolation {
			return "", httpx.ErrInvalidField("/display_name", "minLength", "Display name must not be blank.")
		}
		return "", err
	}
	if err := m.d.Hooks.ProvisionUser(ctx, tx, id); err != nil {
		return "", err
	}
	if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.user.registered", bus.UserActor(id),
		map[string]any{"user_id": id, "handle": in.Handle}); err != nil {
		return "", err
	}
	return id, nil
}

// SetStatus implements Writer.
func (m *Module) SetStatus(ctx context.Context, tx db.Querier, id string, s Status, until *time.Time, actor bus.Actor) error {
	if tx == nil {
		tx = m.d.DB.Pool
	}
	var from string
	err := tx.QueryRow(ctx, `UPDATE users u SET status = $2, suspended_until = $3
		FROM (SELECT id, status FROM users WHERE id = $1 FOR UPDATE) old
		WHERE u.id = old.id RETURNING old.status`, id, string(s), until).Scan(&from)
	if db.IsNoRows(err) {
		return httpx.ErrNotFound()
	}
	if err != nil {
		return err
	}
	data := map[string]any{"user_id": id, "from": from, "to": string(s)}
	if until != nil {
		data["until"] = until.UTC()
	}
	_, err = m.d.Bus.Enqueue(ctx, tx, "webster.user.status_changed", actor, data)
	return err
}

// AdjustCounters implements Writer.
func (m *Module) AdjustCounters(ctx context.Context, tx db.Querier, id string, d CounterDelta) error {
	if tx == nil {
		tx = m.d.DB.Pool
	}
	_, err := tx.Exec(ctx, `UPDATE profiles SET
		follower_count = greatest(0, follower_count + $2), following_count = greatest(0, following_count + $3),
		friend_count = greatest(0, friend_count + $4), site_count = greatest(0, site_count + $5)
		WHERE user_id = $1`, id, d.Followers, d.Following, d.Friends, d.Sites)
	return err
}

// HardDelete implements Writer. The FK actions finish the cascade (ADR-0303).
func (m *Module) HardDelete(ctx context.Context, id string) error {
	_, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, id)
	return err
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) getUser(w http.ResponseWriter, r *http.Request) {
	p, err := m.Profile(r.Context(), httpx.ViewerFrom(r), httpx.PathParam(r, "userId"), "")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

func (m *Module) getUserByHandle(w http.ResponseWriter, r *http.Request) {
	id, from, err := m.ResolveHandle(r.Context(), httpx.PathParam(r, "handle"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, err := m.Profile(r.Context(), httpx.ViewerFrom(r), id, from)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

func (m *Module) selfProfile(w http.ResponseWriter, r *http.Request, status int) {
	v := httpx.ViewerFrom(r)
	p, err := m.Profile(r.Context(), v, v.UserID, "")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, status, p)
}

func validLinkURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" && len(s) <= 2048
}

func (m *Module) updateProfile(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		DisplayName   httpx.Optional[string] `json:"display_name"`
		Bio           httpx.Optional[string] `json:"bio"`
		Pronouns      httpx.Optional[string] `json:"pronouns"`
		Location      httpx.Optional[string] `json:"location"`
		Links         httpx.Optional[[]Link] `json:"links"`
		CoverAssetID  httpx.Optional[string] `json:"cover_asset_id"`
		ProfileSiteID httpx.Optional[string] `json:"profile_site_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	sets := []string{}
	args := []any{v.UserID}
	fields := []string{}
	add := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
		fields = append(fields, col)
	}
	if in.DisplayName.Set {
		dn := strings.TrimSpace(in.DisplayName.Value)
		if in.DisplayName.Null || dn == "" {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/display_name", "minLength", "Display name must not be blank."))
			return
		}
		add("display_name", dn)
	}
	if in.Bio.Set {
		add("bio", in.Bio.Value)
	}
	if in.Pronouns.Set {
		add("pronouns", in.Pronouns.Ptr())
	}
	if in.Location.Set {
		add("location", in.Location.Ptr())
	}
	if in.Links.Set {
		links := in.Links.Value
		if links == nil {
			links = []Link{}
		}
		for i, l := range links {
			if !validLinkURL(l.URL) {
				httpx.WriteError(w, r, httpx.ErrInvalidField(fmt.Sprintf("/links/%d/url", i), "format", "Links must be http(s) URLs."))
				return
			}
		}
		b, _ := json.Marshal(links)
		add("links", b)
	}
	if in.CoverAssetID.Set {
		if !in.CoverAssetID.Null {
			if err := m.checkOwnImage(ctx, v.UserID, in.CoverAssetID.Value, "cover"); err != nil {
				httpx.WriteError(w, r, err)
				return
			}
		}
		add("cover_asset_id", in.CoverAssetID.Ptr())
	}
	if in.ProfileSiteID.Set {
		if !in.ProfileSiteID.Null {
			ok, err := m.profileSites.ValidProfileSite(ctx, v.UserID, in.ProfileSiteID.Value)
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			if !ok {
				httpx.WriteError(w, r, httpx.ErrInvalidField("/profile_site_id", "reference", "The profile site must be one of your live sites of kind profile."))
				return
			}
		}
		add("profile_site_id", in.ProfileSiteID.Ptr())
	}
	if len(sets) == 0 {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/", "minProperties", "Provide at least one field."))
		return
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE profiles SET `+strings.Join(sets, ", ")+` WHERE user_id = $1`, args...); err != nil {
			if db.PgCode(err) == db.CodeCheckViolation {
				return httpx.ErrInvalidField("/", "constraint", "A field is out of range.")
			}
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.user.updated", bus.UserActor(v.UserID),
			map[string]any{"user_id": v.UserID, "fields": fields})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.selfProfile(w, r, http.StatusOK)
}

// checkOwnImage validates an asset used on the profile: owned by the user, an image, ready.
func (m *Module) checkOwnImage(ctx context.Context, userID, assetID, purpose string) error {
	a, err := m.media.Get(ctx, assetID)
	if httpx.IsCode(err, "not_found") || (err == nil && a.OwnerID != userID) {
		return httpx.ErrUnprocessable("not_supported", "The asset must be one of your uploads.")
	}
	if err != nil {
		return err
	}
	if a.Kind != "image" || a.Status != "ready" || (purpose != "" && a.Purpose != purpose) {
		return httpx.ErrUnprocessable("not_supported", fmt.Sprintf("The asset must be a ready image uploaded with purpose %q.", purpose))
	}
	return nil
}

func (m *Module) setAvatar(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		AssetID string `json:"asset_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.checkOwnImage(ctx, v.UserID, in.AssetID, "avatar"); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE profiles SET avatar_asset_id = $2 WHERE user_id = $1`, v.UserID, in.AssetID); err != nil {
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.user.updated", bus.UserActor(v.UserID),
			map[string]any{"user_id": v.UserID, "fields": []string{"avatar_asset_id"}})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.selfProfile(w, r, http.StatusOK)
}

func (m *Module) removeAvatar(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE profiles SET avatar_asset_id = NULL WHERE user_id = $1`, v.UserID); err != nil {
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.user.updated", bus.UserActor(v.UserID),
			map[string]any{"user_id": v.UserID, "fields": []string{"avatar_asset_id"}})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) updateAccount(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Handle   *string `json:"handle"`
		Locale   *string `json:"locale"`
		Timezone *string `json:"timezone"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Timezone != nil {
		if _, err := time.LoadLocation(*in.Timezone); err != nil || *in.Timezone == "" || *in.Timezone == "Local" {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/timezone", "format", "Unknown IANA time zone."))
			return
		}
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		u, err := scanUser(tx.QueryRow(ctx, `SELECT `+userCols+` FROM users u JOIN profiles p ON p.user_id = u.id
			WHERE u.id = $1 FOR UPDATE OF u`, v.UserID))
		if err != nil {
			return err
		}
		var fields []string
		if in.Handle != nil && strings.ToLower(*in.Handle) != u.Handle {
			nh := strings.ToLower(*in.Handle)
			if err := ValidHandle(nh); err != nil {
				return err
			}
			if u.HandleChangedAt != nil && time.Since(*u.HandleChangedAt) < HandleChangeInterval {
				next := u.HandleChangedAt.Add(HandleChangeInterval).UTC()
				return httpx.ErrForbidden("Your handle can be changed once every 14 days.").
					WithDetail("next_change_at", next)
			}
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('handle:' || $1))`, nh); err != nil {
				return err
			}
			if err := handleAvailable(ctx, tx, nh, u.ID); err != nil {
				return err
			}
			from := u.CreatedAt
			if u.HandleChangedAt != nil {
				from = *u.HandleChangedAt
			}
			if _, err := tx.Exec(ctx, `INSERT INTO handle_history (handle, user_id, used_from, used_until, reserved_until)
				VALUES ($1, $2, $3, now(), now() + $4::interval)`, u.Handle, u.ID, from,
				fmt.Sprintf("%d seconds", int(HandleReservation.Seconds()))); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE users SET handle = $2, handle_changed_at = now() WHERE id = $1`, u.ID, nh); err != nil {
				if db.IsUnique(err, "users_handle_key") {
					return httpx.NewError(http.StatusConflict, "handle_taken", "This handle is taken.")
				}
				return err
			}
			if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: u.ID, Action: "user.handle_change",
				TargetType: "user", TargetID: u.ID, Metadata: map[string]any{"from": u.Handle, "to": nh}}); err != nil {
				return err
			}
			if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.user.handle_changed", bus.UserActor(u.ID),
				map[string]any{"user_id": u.ID, "old_handle": u.Handle, "new_handle": nh}); err != nil {
				return err
			}
		}
		if in.Locale != nil && *in.Locale != u.Locale {
			if _, err := tx.Exec(ctx, `UPDATE users SET locale = $2 WHERE id = $1`, u.ID, *in.Locale); err != nil {
				return err
			}
			fields = append(fields, "locale")
		}
		if in.Timezone != nil && *in.Timezone != u.Timezone {
			if _, err := tx.Exec(ctx, `UPDATE users SET timezone = $2 WHERE id = $1`, u.ID, *in.Timezone); err != nil {
				return err
			}
			fields = append(fields, "timezone")
		}
		if len(fields) > 0 {
			if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.user.updated", bus.UserActor(u.ID),
				map[string]any{"user_id": u.ID, "fields": fields}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	me, err := m.Me(ctx, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, me)
}

type deviceJSON struct {
	ID           string    `json:"id"`
	Platform     string    `json:"platform"`
	PushProvider string    `json:"push_provider"`
	HasPushToken bool      `json:"has_push_token"`
	AppVersion   *string   `json:"app_version"`
	CreatedAt    time.Time `json:"created_at"`
	LastSeenAt   time.Time `json:"last_seen_at"`
}

func (m *Module) registerDevice(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Platform     string  `json:"platform"`
		PushProvider string  `json:"push_provider"`
		PushToken    *string `json:"push_token"`
		AppVersion   *string `json:"app_version"`
		Locale       *string `json:"locale"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out deviceJSON
	var id string
	err := m.d.DB.Pool.QueryRow(ctx, `
		INSERT INTO devices (id, user_id, platform, push_provider, push_token, app_version, locale)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (push_provider, push_token) WHERE push_token IS NOT NULL DO UPDATE
		  SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, app_version = EXCLUDED.app_version,
		      locale = EXCLUDED.locale, last_seen_at = now(), disabled_at = NULL
		RETURNING id, platform, push_provider, push_token IS NOT NULL, app_version, created_at, last_seen_at`,
		ids.New(ids.Device), v.UserID, in.Platform, in.PushProvider, in.PushToken, in.AppVersion, in.Locale).
		Scan(&id, &out.Platform, &out.PushProvider, &out.HasPushToken, &out.AppVersion, &out.CreatedAt, &out.LastSeenAt)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out.ID = id
	out.CreatedAt, out.LastSeenAt = out.CreatedAt.UTC(), out.LastSeenAt.UTC()
	httpx.JSON(w, http.StatusCreated, out)
}

func (m *Module) unregisterDevice(w http.ResponseWriter, r *http.Request) {
	v := httpx.ViewerFrom(r)
	tag, err := m.d.DB.Pool.Exec(r.Context(), `DELETE FROM devices WHERE id = $1 AND user_id = $2`,
		httpx.PathParam(r, "deviceId"), v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------------------------------------------------------
// Search fallback, export
// ---------------------------------------------------------------------------------------------------------------

// searchFallback answers user searches from Postgres (trigram indexes users_handle_trgm, profiles_display_name_trgm)
// when Meilisearch is down. Only active, searchable users are returned (D-5.7).
func (m *Module) searchFallback(ctx context.Context, q search.Query) (search.Result, error) {
	pattern := "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(strings.ToLower(q.Text)) + "%"
	rows, err := m.d.DB.Pool.Query(ctx, `
		SELECT u.id, u.handle, p.display_name, p.verified
		FROM users u JOIN profiles p ON p.user_id = u.id JOIN privacy_settings ps ON ps.user_id = u.id
		WHERE u.status = 'active' AND ps.searchable AND (u.handle ILIKE $1 OR p.display_name ILIKE $1)
		ORDER BY similarity(u.handle, $2) DESC, u.id LIMIT $3 OFFSET $4`, pattern, strings.ToLower(q.Text), q.Limit, q.Offset)
	if err != nil {
		return search.Result{}, err
	}
	defer rows.Close()
	var res search.Result
	for rows.Next() {
		var id, handle, name string
		var verified bool
		if err := rows.Scan(&id, &handle, &name, &verified); err != nil {
			return res, err
		}
		res.Hits = append(res.Hits, search.Hit{ID: id, Doc: map[string]any{"id": id, "handle": handle,
			"display_name": name, "verified": verified}})
	}
	res.Total = len(res.Hits)
	return res, rows.Err()
}

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	u, err := m.Get(ctx, userID)
	if err != nil {
		return err
	}
	if err := w.WriteJSON("account.json", map[string]any{"id": u.ID, "handle": u.Handle, "email": u.Email,
		"email_verified": u.EmailVerified, "status": u.Status, "locale": u.Locale, "timezone": u.Timezone,
		"created_at": u.CreatedAt, "handle_changed_at": u.HandleChangedAt}); err != nil {
		return err
	}
	if err := w.WriteJSON("profile.json", map[string]any{"display_name": u.DisplayName, "bio": u.Bio,
		"pronouns": u.Pronouns, "location": u.Location, "links": u.Links, "avatar_asset_id": u.AvatarAssetID,
		"cover_asset_id": u.CoverAssetID, "profile_site_id": u.ProfileSiteID, "verified": u.Verified,
		"counts": Counts{Followers: u.FollowerCount, Following: u.FollowingCount, Friends: u.FriendCount, Sites: u.SiteCount}}); err != nil {
		return err
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT handle, used_from, used_until FROM handle_history WHERE user_id = $1 ORDER BY used_until`, userID)
	if err != nil {
		return err
	}
	var hist []map[string]any
	for rows.Next() {
		var h string
		var from, until time.Time
		if err := rows.Scan(&h, &from, &until); err != nil {
			rows.Close()
			return err
		}
		hist = append(hist, map[string]any{"handle": h, "used_from": from.UTC(), "used_until": until.UTC()})
	}
	rows.Close()
	if err := w.WriteJSON("handle_history.json", hist); err != nil {
		return err
	}
	devs, err := m.Devices(ctx, userID)
	if err != nil {
		return err
	}
	list := make([]map[string]any, 0, len(devs))
	for _, d := range devs {
		list = append(list, map[string]any{"id": d.ID, "platform": d.Platform, "push_provider": d.Provider,
			"app_version": d.AppVersion, "created_at": d.CreatedAt.UTC(), "last_seen_at": d.LastSeenAt.UTC()})
	}
	return w.WriteJSON("devices.json", list)
}
