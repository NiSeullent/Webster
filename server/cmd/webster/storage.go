package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"webster/server/internal/platform/config"
	"webster/server/internal/platform/storage"
)

// storageCmd implements `webster storage export <dir>` and `webster storage import <dir>`: a bucket mirror used by
// deploy/scripts/backup.sh and restore.sh (no external S3 tooling needed). The directory holds the objects under their
// keys plus _index.json (key, size, content type).
func storageCmd(ctx context.Context, cfg *config.Config, args []string) error {
	if len(args) != 2 || (args[0] != "export" && args[0] != "import") {
		return errors.New("usage: webster storage export|import <dir>")
	}
	s, err := storage.Open(ctx, storage.Config{Endpoint: cfg.S3Endpoint, AccessKey: cfg.S3AccessKey, SecretKey: cfg.S3SecretKey,
		Region: cfg.S3Region, UseSSL: cfg.S3UseSSL, Bucket: cfg.S3Bucket})
	if err != nil {
		return err
	}
	dir := args[1]
	if args[0] == "export" {
		return exportBucket(ctx, s, dir)
	}
	return importBucket(ctx, s, dir)
}

func exportBucket(ctx context.Context, s *storage.S3, dir string) error {
	// Backups hold personal data: owner-only directories and files whatever the caller's umask (docs/ops/backup.md).
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	var index []storage.ObjectInfo
	err := s.Walk(ctx, "", func(o storage.ObjectInfo) error {
		if strings.Contains(o.Key, "..") || strings.HasPrefix(o.Key, "/") {
			return fmt.Errorf("refusing unsafe key %q", o.Key)
		}
		p := filepath.Join(dir, "objects", filepath.FromSlash(o.Key))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			return err
		}
		rc, err := s.Get(ctx, o.Key)
		if err != nil {
			return err
		}
		defer rc.Close()
		f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
		if err != nil {
			return err
		}
		if _, err := io.Copy(f, rc); err != nil {
			f.Close()
			return err
		}
		index = append(index, o)
		return f.Close()
	})
	if err != nil {
		return err
	}
	b, _ := json.MarshalIndent(map[string]any{"bucket": s.Bucket(), "objects": index}, "", " ")
	if err := os.WriteFile(filepath.Join(dir, "_index.json"), b, 0o600); err != nil {
		return err
	}
	fmt.Printf("exported %d objects from %s to %s\n", len(index), s.Bucket(), dir)
	return nil
}

func importBucket(ctx context.Context, s *storage.S3, dir string) error {
	b, err := os.ReadFile(filepath.Join(dir, "_index.json"))
	if err != nil {
		return err
	}
	var idx struct {
		Objects []storage.ObjectInfo `json:"objects"`
	}
	if err := json.Unmarshal(b, &idx); err != nil {
		return err
	}
	for _, o := range idx.Objects {
		if strings.Contains(o.Key, "..") {
			return fmt.Errorf("refusing unsafe key %q", o.Key)
		}
		f, err := os.Open(filepath.Join(dir, "objects", filepath.FromSlash(o.Key)))
		if err != nil {
			return err
		}
		st, _ := f.Stat()
		err = s.Put(ctx, o.Key, f, st.Size(), o.ContentType)
		f.Close()
		if err != nil {
			return err
		}
	}
	fmt.Printf("imported %d objects into %s\n", len(idx.Objects), s.Bucket())
	return nil
}
