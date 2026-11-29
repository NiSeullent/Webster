package sites

import (
	"context"
	"encoding/json"
	"time"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/ids"
)

// Studio status cache (server-modules.md §2.6, ADR-0820): the `sites-build-status` consumer keeps the latest completed
// build of each project in Valkey; getStudioSite / listStudioSites render it as StudioSite.last_build. Live updates
// reach Studio as `build.completed` frames (compile provides realtime.BuildRenderer). Without Valkey last_build is null.

// StudioBuildStatus is the OpenAPI StudioBuildStatus.
type StudioBuildStatus struct {
	BuildID      string    `json:"build_id"`
	Kind         string    `json:"kind"`
	Status       string    `json:"status"`
	ErrorCount   int       `json:"error_count"`
	WarningCount int       `json:"warning_count"`
	CompletedAt  time.Time `json:"completed_at"`
}

const buildStatusTTL = 30 * 24 * time.Hour

func (m *Module) buildStatusKey(siteID string) string {
	return m.d.Cache.Key("sites", "studio_build", siteID)
}

// onCompileCompleted stores the build summary unless a newer build (ULIDs sort by time) is already recorded.
func (m *Module) onCompileCompleted(ctx context.Context, ev bus.Event) error {
	if m.d.Cache == nil {
		return nil
	}
	var d struct {
		BuildID      string `json:"build_id"`
		SiteID       string `json:"site_id"`
		Kind         string `json:"kind"`
		Status       string `json:"status"`
		ErrorCount   int    `json:"error_count"`
		WarningCount int    `json:"warning_count"`
	}
	if err := ev.Decode(&d); err != nil {
		return bus.Permanent(err)
	}
	if !ids.Valid(d.SiteID, "sit_") || !ids.Valid(d.BuildID, "bld_") {
		return nil
	}
	st := StudioBuildStatus{BuildID: d.BuildID, Kind: d.Kind, Status: d.Status, ErrorCount: d.ErrorCount,
		WarningCount: d.WarningCount, CompletedAt: ev.OccurredAt.UTC()}
	if st.CompletedAt.IsZero() {
		st.CompletedAt = m.d.Clock.Now().UTC()
	}
	key := m.buildStatusKey(d.SiteID)
	if cur, ok := m.buildStatus(ctx, d.SiteID); ok && cur.BuildID > st.BuildID {
		return nil // an older event delivered late
	}
	b, _ := json.Marshal(st)
	if err := m.d.Cache.Set(ctx, key, b, buildStatusTTL).Err(); err != nil {
		return bus.Retry(err, time.Second)
	}
	return nil
}

// buildStatus reads the cached status (ok=false when none or Valkey is unavailable).
func (m *Module) buildStatus(ctx context.Context, siteID string) (StudioBuildStatus, bool) {
	var st StudioBuildStatus
	if m.d.Cache == nil {
		return st, false
	}
	b, err := m.d.Cache.Get(ctx, m.buildStatusKey(siteID)).Bytes()
	if err != nil || json.Unmarshal(b, &st) != nil || st.BuildID == "" {
		return st, false
	}
	return st, true
}
