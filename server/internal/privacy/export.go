package privacy

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
)

// zipWriter implements ExportWriter for one exporter directory and records a manifest entry per file.
type zipWriter struct {
	zw       *zip.Writer
	dir      string
	manifest *[]manifestEntry
}

type manifestEntry struct {
	Path   string `json:"path"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

func cleanPath(p string) (string, error) {
	c := path.Clean("/" + strings.ReplaceAll(p, `\`, "/"))
	if c == "/" || strings.Contains(c, "..") {
		return "", fmt.Errorf("privacy: invalid export path %q", p)
	}
	return strings.TrimPrefix(c, "/"), nil
}

func (z *zipWriter) WriteJSON(p string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return z.WriteFile(p, strings.NewReader(string(b)+"\n"))
}

func (z *zipWriter) WriteFile(p string, r io.Reader) error {
	cp, err := cleanPath(p)
	if err != nil {
		return err
	}
	full := z.dir + "/" + cp
	f, err := z.zw.CreateHeader(&zip.FileHeader{Name: full, Method: zip.Deflate, Modified: time.Now().UTC()})
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), r)
	if err != nil {
		return err
	}
	*z.manifest = append(*z.manifest, manifestEntry{Path: full, Bytes: n, SHA256: hex.EncodeToString(h.Sum(nil))})
	return nil
}

// runExport is the privacy-export consumer: it builds the ZIP through every registered Exporter, uploads it and
// marks the request ready (D-8.2). Re-deliveries rebuild the archive under the same deterministic key.
func (m *Module) runExport(ctx context.Context, ev bus.Event) error {
	var in struct {
		ExportID string `json:"export_id"`
		UserID   string `json:"user_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	var status, userID string
	err := m.d.DB.Pool.QueryRow(ctx, `UPDATE data_export_requests SET status = 'running', started_at = now()
		WHERE id = $1 AND status IN ('queued', 'running') RETURNING status, user_id`, in.ExportID).Scan(&status, &userID)
	if db.IsNoRows(err) {
		return nil // ready, failed or expired: already done
	}
	if err != nil {
		return err
	}
	key := "exports/" + userID + "/" + in.ExportID + ".zip"
	size, sum, buildErr := m.buildArchive(ctx, in.ExportID, userID, key)
	if buildErr != nil {
		if ev.Delivery < 3 {
			return bus.Retry(buildErr, 5*time.Second)
		}
		m.log.ErrorContext(ctx, "data export failed", "export_id", in.ExportID, "err", buildErr)
		_, err := m.d.DB.Pool.Exec(ctx, `UPDATE data_export_requests SET status = 'failed', completed_at = now(),
			error = 'The export could not be built. Please request a new one.' WHERE id = $1`, in.ExportID)
		return err
	}
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE data_export_requests SET status = 'ready', object_key = $2, bytes = $3, sha256 = $4,
			completed_at = now(), expires_at = now() + $5::interval, error = NULL WHERE id = $1`, in.ExportID, key, size, sum,
			fmt.Sprintf("%d seconds", int(m.d.Config.ExportTTL.Seconds()))); err != nil {
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.privacy.export_ready", bus.SystemActor(),
			map[string]any{"export_id": in.ExportID, "user_id": userID})
		return err
	})
}

func (m *Module) buildArchive(ctx context.Context, exportID, userID, key string) (int64, string, error) {
	tmp, err := os.CreateTemp("", "webster-export-*.zip")
	if err != nil {
		return 0, "", err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	zw := zip.NewWriter(tmp)
	var manifest []manifestEntry
	exporters := m.d.Hooks.Exporters()
	sort.SliceStable(exporters, func(i, j int) bool { return exporters[i].Name() < exporters[j].Name() })
	for _, e := range exporters {
		bus.InProgress(ctx)
		if err := e.ExportUser(ctx, userID, &zipWriter{zw: zw, dir: e.Name(), manifest: &manifest}); err != nil {
			return 0, "", fmt.Errorf("exporter %s: %w", e.Name(), err)
		}
	}
	mb, _ := json.MarshalIndent(map[string]any{"export_id": exportID, "user_id": userID, "format": "webster-export/1",
		"created_at": time.Now().UTC(), "files": manifest}, "", "  ")
	f, err := zw.Create("manifest.json")
	if err != nil {
		return 0, "", err
	}
	if _, err := f.Write(mb); err != nil {
		return 0, "", err
	}
	if err := zw.Close(); err != nil {
		return 0, "", err
	}
	size, err := tmp.Seek(0, io.SeekEnd)
	if err != nil {
		return 0, "", err
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return 0, "", err
	}
	h := sha256.New()
	if _, err := io.Copy(h, tmp); err != nil {
		return 0, "", err
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return 0, "", err
	}
	if err := m.d.Storage.Put(ctx, key, tmp, size, "application/zip"); err != nil {
		return 0, "", err
	}
	return size, hex.EncodeToString(h.Sum(nil)), nil
}
