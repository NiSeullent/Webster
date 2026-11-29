// Package cache connects to Valkey (Redis protocol, go-redis v9) and namespaces keys with WEBSTER_NAMESPACE.
package cache

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// Cache is a Valkey client plus the key namespace.
type Cache struct {
	*redis.Client
	NS string
}

// Open connects to url (redis://host:port/db). The DB index selects the agent/environment (brief §7).
func Open(ctx context.Context, url, namespace string) (*Cache, error) {
	opt, err := redis.ParseURL(url)
	if err != nil {
		return nil, fmt.Errorf("cache: parse url: %w", err)
	}
	opt.DialTimeout = 3 * time.Second
	opt.ReadTimeout = 2 * time.Second
	opt.WriteTimeout = 2 * time.Second
	c := redis.NewClient(opt)
	pctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := c.Ping(pctx).Err(); err != nil {
		// Valkey is optional for readiness ("degraded"); return the client anyway so it reconnects later.
		return &Cache{Client: c, NS: namespace}, fmt.Errorf("cache: ping: %w", err)
	}
	return &Cache{Client: c, NS: namespace}, nil
}

// Key builds "<ns>:<part>:<part>…" (no namespace prefix when NS is empty).
func (c *Cache) Key(parts ...string) string {
	k := strings.Join(parts, ":")
	if c.NS == "" {
		return k
	}
	return c.NS + ":" + k
}

// DeletePattern removes keys matching the namespaced pattern (SCAN, never KEYS). Used by erasure and tests.
func (c *Cache) DeletePattern(ctx context.Context, pattern string) (int, error) {
	n := 0
	iter := c.Scan(ctx, 0, c.Key(pattern), 500).Iterator()
	batch := make([]string, 0, 500)
	for iter.Next(ctx) {
		batch = append(batch, iter.Val())
		if len(batch) == cap(batch) {
			if err := c.Del(ctx, batch...).Err(); err != nil {
				return n, err
			}
			n += len(batch)
			batch = batch[:0]
		}
	}
	if err := iter.Err(); err != nil {
		return n, err
	}
	if len(batch) > 0 {
		if err := c.Del(ctx, batch...).Err(); err != nil {
			return n, err
		}
		n += len(batch)
	}
	return n, nil
}
