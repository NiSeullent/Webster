package compile

import (
	"context"
	"encoding/json"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/realtime"
)

// realtime.BuildRenderer: `compile.completed` → `build.completed` frames for the site owner (Studio status, ADR-0820).
var _ realtime.BuildRenderer = (*Module)(nil)

// BuildForOwner implements realtime.BuildRenderer: the OpenAPI Build (as getBuild renders it) when ownerID owns the
// build's site; not_found otherwise (the frame is then dropped).
func (m *Module) BuildForOwner(ctx context.Context, buildID types.BuildID, ownerID types.UserID) (json.RawMessage, error) {
	b, err := m.Get(ctx, buildID)
	if err != nil {
		return nil, err
	}
	ref, ok, err := m.sites.SiteRef(ctx, b.SiteID)
	if err != nil {
		return nil, err
	}
	if !ok || ref.OwnerID != ownerID || ownerID == "" {
		return nil, httpx.ErrNotFound()
	}
	return json.Marshal(b.ToJSON(m.d.Config.PublicURL))
}
