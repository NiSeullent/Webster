package business

import (
	"context"

	"webster/server/internal/kernel"
)

// Seed implements kernel.Seeder.
func (m *Module) Seed(ctx context.Context, s *kernel.SeedContext) error { return nil }
