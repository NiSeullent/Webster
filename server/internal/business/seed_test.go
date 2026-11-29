package business_test

import (
	"context"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"webster/server/internal/business"
	"webster/server/internal/seed"
	"webster/server/internal/testkit"
)

// TestSeedDataInSync: seeddata/ is a byte copy of the repository's samples/ (Go's embed cannot reach outside the module).
func TestSeedDataInSync(t *testing.T) {
	root := "../../../samples"
	if _, err := os.Stat(root); err != nil {
		t.Skipf("samples/ not available: %v", err)
	}
	n := 0
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		parts := strings.SplitN(filepath.ToSlash(rel), "/", 2)
		files, err := business.SampleFiles(parts[0])
		if err != nil {
			t.Errorf("sample %s not embedded: %v", parts[0], err)
			return nil
		}
		want, _ := os.ReadFile(p)
		if files[parts[1]] != string(want) {
			t.Errorf("seeddata/%s differs from samples/%s (copy it)", rel, rel)
		}
		n++
		return nil
	})
	if err != nil || n < 6 {
		t.Fatalf("walk: %v (%d files)", err, n)
	}
}

// TestSeedPublishesSamples runs `webster seed` (A04 accounts + every module's Seeder) twice: the sample sites are
// published through the real API and sandbox, the businesses are linked with their catalog ids synced into the
// sites, two listings are on the marketplace, and the second run changes nothing.
func TestSeedPublishesSamples(t *testing.T) {
	env := testkit.Start(t)
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		if _, err := seed.Run(ctx, env.Deps, env.App.Modules, "", testkit.Logger()); err != nil {
			t.Fatalf("seed run %d: %v", i, err)
		}
	}
	if n := env.QueryInt(`SELECT count(*) FROM sites WHERE state = 'published' AND visibility = 'public'
		AND slug IN ('jiwoo', 'hanbit-robotics', 'yuna', 'first-10k', 'yoon-ceramics', 'hanas-kitchen')`); n != 6 {
		t.Fatalf("published samples: %d", n)
	}
	// The personal sample's photo is a project asset (through the media pipeline, with a BlurHash), not a source file,
	// and anonymous viewers of the published site can load it (ADR-0846).
	var photo string
	if err := env.Deps.DB.Pool.QueryRow(ctx, `SELECT a.id FROM assets a JOIN sites s ON s.id = a.site_id
		WHERE s.slug = 'jiwoo' AND a.path = 'jiwoo.jpg' AND a.placeholder IS NOT NULL AND a.mime = 'image/jpeg'`).Scan(&photo); err != nil {
		t.Fatalf("sample photo asset: %v", err)
	}
	if n := env.QueryInt(`SELECT count(*) FROM site_files WHERE path LIKE '%.jpg'`); n != 0 {
		t.Fatalf("images stored as source files: %d", n)
	}
	env.Client().Get("/v1/media/" + photo + "/content?w=160").Expect(302)
	const seeded = `(SELECT id FROM users WHERE handle IN ('jiwoo.kim','juno.choi','yuna.han','taeyang.kang','dohyun.yoon','hana.lee'))`
	const biz = `(SELECT id FROM businesses WHERE owner_id IN ` + seeded + `)`
	if n := env.QueryInt(`SELECT count(*) FROM businesses WHERE site_id IS NOT NULL AND owner_id IN ` + seeded); n != 4 {
		t.Fatalf("linked businesses: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM products WHERE business_id IN ` + biz); n != 7 {
		t.Fatalf("products: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM services WHERE business_id IN ` + biz); n != 2 {
		t.Fatalf("services: %d", n)
	}
	// The published shop references the real product ids (catalog sync), not the samples' placeholders.
	if n := env.QueryInt(`SELECT count(*) FROM site_files f JOIN sites s ON s.id = f.site_id JOIN products p ON f.content LIKE '%' || p.id || '%'
		WHERE s.slug = 'yoon-ceramics' AND f.path = 'main.wview'`); n != 4 {
		t.Fatalf("synced product ids in the shop: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM site_files f JOIN sites s ON s.id = f.site_id WHERE s.owner_id IN ` + seeded + `
		AND (f.content LIKE '%prd_01JC0FFEE%' OR f.content LIKE '%svc_01JC0FFEE%')`); n != 0 {
		t.Fatalf("placeholder ids left: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM marketplace_listings WHERE status = 'published' AND seller_id IN ` + seeded); n != 2 {
		t.Fatalf("listings: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM orders WHERE buyer_id IN ` + seeded); n != 1 {
		t.Fatalf("demo orders: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM booking_requests WHERE user_id IN ` + seeded); n != 1 {
		t.Fatalf("demo bookings: %d", n)
	}
	anon := env.Client()
	var bizID string
	if err := env.Deps.DB.Pool.QueryRow(ctx, `SELECT id FROM businesses WHERE name = 'Yoon Ceramics'`).Scan(&bizID); err != nil {
		t.Fatal(err)
	}
	if items := anon.Get("/v1/businesses/" + bizID + "/products").Expect(200).Map()["items"].([]any); len(items) != 4 {
		t.Fatalf("public products: %d", len(items))
	}
	if items := anon.Get("/v1/marketplace/listings?q=" + url.QueryEscape("Sage & Clay")).Expect(200).Map()["items"].([]any); len(items) != 1 {
		t.Fatalf("browse: %d", len(items))
	}
}
