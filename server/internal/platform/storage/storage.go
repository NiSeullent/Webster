// Package storage is the S3-compatible object store adapter (minio-go v7). One bucket per namespace
// (`webster-<ns>`), created on startup. Objects are never publicly addressable: clients receive short-lived signed
// URLs (or go through access-checked API redirects).
package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// SignOpts customise a signed GET.
type SignOpts struct {
	ContentType        string // response Content-Type override
	ContentDisposition string // e.g. `attachment; filename="export.zip"`
	CacheControl       string // response Cache-Control override (e.g. "private, max-age=600")
}

// Store is the module-facing interface (server-modules.md §2.1).
type Store interface {
	Put(ctx context.Context, key string, r io.Reader, size int64, contentType string) error
	Get(ctx context.Context, key string) (io.ReadCloser, error)
	Delete(ctx context.Context, key string) error
	SignedGetURL(ctx context.Context, key string, ttl time.Duration, opts SignOpts) (string, error)
}

// ErrNotFound is returned by Get for a missing object.
var ErrNotFound = errors.New("storage: object not found")

// S3 implements Store.
type S3 struct {
	client *minio.Client // data plane
	signer *minio.Client // signs URLs for the externally visible endpoint
	bucket string
	region string
}

// Config for Open.
type Config struct {
	Endpoint  string // host:port
	PublicURL string // optional http(s)://host[:port] used in signed URLs handed to clients
	AccessKey string
	SecretKey string
	Region    string
	UseSSL    bool
	Bucket    string
}

// Open connects and ensures the bucket exists.
func Open(ctx context.Context, c Config) (*S3, error) {
	opts := &minio.Options{Creds: credentials.NewStaticV4(c.AccessKey, c.SecretKey, ""), Secure: c.UseSSL, Region: c.Region}
	cl, err := minio.New(c.Endpoint, opts)
	if err != nil {
		return nil, fmt.Errorf("storage: client: %w", err)
	}
	s := &S3{client: cl, signer: cl, bucket: c.Bucket, region: c.Region}
	if c.PublicURL != "" {
		u, err := url.Parse(c.PublicURL)
		if err != nil || u.Host == "" {
			return nil, fmt.Errorf("storage: WEBSTER_S3_PUBLIC_URL %q is not a URL", c.PublicURL)
		}
		sopts := &minio.Options{Creds: opts.Creds, Secure: u.Scheme == "https", Region: c.Region}
		if s.signer, err = minio.New(u.Host, sopts); err != nil {
			return nil, fmt.Errorf("storage: signer: %w", err)
		}
	}
	if err := s.EnsureBucket(ctx); err != nil {
		return s, err
	}
	return s, nil
}

// Bucket returns the bucket name.
func (s *S3) Bucket() string { return s.bucket }

// EnsureBucket creates the bucket when missing.
func (s *S3) EnsureBucket(ctx context.Context) error {
	ok, err := s.client.BucketExists(ctx, s.bucket)
	if err != nil {
		return fmt.Errorf("storage: bucket check: %w", err)
	}
	if ok {
		return nil
	}
	if err := s.client.MakeBucket(ctx, s.bucket, minio.MakeBucketOptions{Region: s.region}); err != nil {
		if ok, _ := s.client.BucketExists(ctx, s.bucket); ok {
			return nil
		}
		return fmt.Errorf("storage: create bucket %s: %w", s.bucket, err)
	}
	return nil
}

func (s *S3) Put(ctx context.Context, key string, r io.Reader, size int64, contentType string) error {
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	_, err := s.client.PutObject(ctx, s.bucket, key, r, size, minio.PutObjectOptions{ContentType: contentType})
	if err != nil {
		return fmt.Errorf("storage: put %s: %w", key, err)
	}
	return nil
}

func (s *S3) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	obj, err := s.client.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, fmt.Errorf("storage: get %s: %w", key, err)
	}
	if _, err := obj.Stat(); err != nil {
		obj.Close()
		if minio.ToErrorResponse(err).Code == "NoSuchKey" {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("storage: stat %s: %w", key, err)
	}
	return obj, nil
}

// Exists reports whether an object exists.
func (s *S3) Exists(ctx context.Context, key string) (bool, error) {
	_, err := s.client.StatObject(ctx, s.bucket, key, minio.StatObjectOptions{})
	if err == nil {
		return true, nil
	}
	if minio.ToErrorResponse(err).Code == "NoSuchKey" {
		return false, nil
	}
	return false, fmt.Errorf("storage: stat %s: %w", key, err)
}

func (s *S3) Delete(ctx context.Context, key string) error {
	err := s.client.RemoveObject(ctx, s.bucket, key, minio.RemoveObjectOptions{})
	if err != nil && minio.ToErrorResponse(err).Code != "NoSuchKey" {
		return fmt.Errorf("storage: delete %s: %w", key, err)
	}
	return nil
}

// CountPrefix counts the objects under prefix, stopping at limit.
func (s *S3) CountPrefix(ctx context.Context, prefix string, limit int) (int, error) {
	ctx, cancel := context.WithCancel(ctx) // stops the listing goroutine when we return early
	defer cancel()
	n := 0
	for obj := range s.client.ListObjects(ctx, s.bucket, minio.ListObjectsOptions{Prefix: prefix, Recursive: true}) {
		if obj.Err != nil {
			return n, obj.Err
		}
		if n++; n >= limit {
			break
		}
	}
	return n, nil
}

// DeletePrefix removes every object under prefix (erasure, tests).
func (s *S3) DeletePrefix(ctx context.Context, prefix string) (int, error) {
	n := 0
	for obj := range s.client.ListObjects(ctx, s.bucket, minio.ListObjectsOptions{Prefix: prefix, Recursive: true}) {
		if obj.Err != nil {
			return n, obj.Err
		}
		if err := s.Delete(ctx, obj.Key); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

func (s *S3) SignedGetURL(ctx context.Context, key string, ttl time.Duration, opts SignOpts) (string, error) {
	q := url.Values{}
	if opts.ContentType != "" {
		q.Set("response-content-type", opts.ContentType)
	}
	if opts.ContentDisposition != "" {
		q.Set("response-content-disposition", opts.ContentDisposition)
	}
	if opts.CacheControl != "" {
		q.Set("response-cache-control", opts.CacheControl)
	}
	u, err := s.signer.PresignedGetObject(ctx, s.bucket, key, ttl, q)
	if err != nil {
		return "", fmt.Errorf("storage: sign %s: %w", key, err)
	}
	return u.String(), nil
}

// Healthy checks the bucket is reachable.
func (s *S3) Healthy(ctx context.Context) error {
	_, err := s.client.BucketExists(ctx, s.bucket)
	return err
}

// RemoveBucket deletes all objects and the bucket (test kit only).
func (s *S3) RemoveBucket(ctx context.Context) error {
	if _, err := s.DeletePrefix(ctx, ""); err != nil {
		return err
	}
	return s.client.RemoveBucket(ctx, s.bucket)
}

// ObjectInfo describes a stored object.
type ObjectInfo struct {
	Key         string
	Size        int64
	ContentType string
	ETag        string
}

// Walk calls fn for every object under prefix (backup tooling).
func (s *S3) Walk(ctx context.Context, prefix string, fn func(ObjectInfo) error) error {
	for obj := range s.client.ListObjects(ctx, s.bucket, minio.ListObjectsOptions{Prefix: prefix, Recursive: true, WithMetadata: true}) {
		if obj.Err != nil {
			return obj.Err
		}
		ct := obj.ContentType
		if ct == "" {
			if st, err := s.client.StatObject(ctx, s.bucket, obj.Key, minio.StatObjectOptions{}); err == nil {
				ct = st.ContentType
			}
		}
		if err := fn(ObjectInfo{Key: obj.Key, Size: obj.Size, ContentType: ct, ETag: obj.ETag}); err != nil {
			return err
		}
	}
	return nil
}

// SafeKeyPart replaces characters that are awkward in object keys.
func SafeKeyPart(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-' || r == '.' {
			return r
		}
		return '_'
	}, s)
}
