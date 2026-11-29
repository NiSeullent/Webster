// Package realtime is the WebSocket hub at /v1/ws (realtime.md Part A) and the realtime-fanout consumer
// (realtime.md §10–§11). It owns no tables; Valkey holds presence, connection registries and per-user replay
// streams. Multi-instance delivery uses core NATS subjects: `webster.rt.user.<id>` (rendered durable frames),
// `webster.rt.conv.<id>` (typing, presence) and `webster.rt.ctl` (close sockets anywhere).
package realtime

import (
	"context"
	"encoding/json"

	"webster/server/internal/platform/types"
)

// Hub is used by other modules (server-modules.md §2.15).
type Hub interface {
	DisconnectSession(ctx context.Context, sessionID string, code int) error
	DisconnectUser(ctx context.Context, userID types.UserID, code int) error
	Online(ctx context.Context, userIDs []types.UserID) (map[types.UserID]bool, error)
}

// BuildRenderer renders the OpenAPI Build of a `compile.completed` event for the site owner (`build.completed`
// frames). Consumer-side contract provided by compile (A07); without it the frame is not sent.
type BuildRenderer interface {
	BuildForOwner(ctx context.Context, buildID types.BuildID, ownerID types.UserID) (json.RawMessage, error)
}

// Close codes (RT-5.4).
const (
	CloseNormal       = 1000
	CloseGoingAway    = 1001
	CloseInternal     = 1011
	CloseUnauthorized = 4001
	CloseRevoked      = 4003
	CloseSlowConsumer = 4008
	CloseReplaced     = 4009
	CloseRateLimited  = 4029
	CloseProtocol     = 4400
)
