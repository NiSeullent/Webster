// Package sitestest publishes sites in integration tests of any module through the REAL API: create the project,
// put the files, save a version and publish it with explicit confirmation — which runs the real sandboxed compile
// (`node packages/cli/dist/wv.mjs compile`). Build the CLI first: `pnpm turbo run build --filter=@webster/cli`
// (importing this package makes testkit.Main fail fast when wv.mjs is missing or stale: compile.CheckCLI).
//
//	func TestMain(m *testing.M) { testkit.Main(m) }
//
//	func TestSomething(t *testing.T) {
//		env := testkit.Start(t)
//		owner := env.NewUser()
//		siteID, buildID := sitestest.Publish(t, env, owner, sitestest.Sample("business"), sitestest.Options{Visibility: "public"})
//		p := sitestest.PublishSample(t, env, owner, "profile")            // → Published{SiteID, VersionID, BuildID, Pages …}
//		_, _ = siteID, buildID
//		_ = p
//	}
//
// Samples (testdata/<name>/): "profile" (3 pages, one hidden), "portfolio" (2 files: main.wview + cards.wcomp, tags),
// "business" (forms "contact" and "newsletter"), "story" (kind story, 3 pages). None of them uses asset(), so they
// publish without uploads.
package sitestest

import (
	"embed"
	"io/fs"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/getkin/kin-openapi/openapi3filter"

	"webster/server/internal/compile"
	"webster/server/internal/testkit"
)

// The contract validator of testkit decodes JSON bodies only; .wvb responses (downloadPreviewBundle, getSiteBundle)
// are binary. Importing sitestest registers the media type so those responses validate as files.
func init() {
	openapi3filter.RegisterBodyDecoder(compile.BundleContentType, openapi3filter.FileBodyDecoder)
	testkit.RequireCLI() // publishing runs the real compiler: fail fast when wv.mjs is missing or stale
}

//go:embed testdata
var samples embed.FS

// SampleNames lists the ready-made sources.
func SampleNames() []string {
	ents, _ := samples.ReadDir("testdata")
	var out []string
	for _, e := range ents {
		if e.IsDir() {
			out = append(out, e.Name())
		}
	}
	sort.Strings(out)
	return out
}

// Sample returns a copy of the files of a ready-made source (panics for an unknown name).
func Sample(name string) map[string]string {
	out := map[string]string{}
	root := "testdata/" + name
	err := fs.WalkDir(samples, root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := samples.ReadFile(p)
		if err != nil {
			return err
		}
		out[strings.TrimPrefix(p, root+"/")] = string(b)
		return nil
	})
	if err != nil || len(out) == 0 {
		panic("sitestest: unknown sample " + name)
	}
	return out
}

// Options tune Publish. Zero values: kind from the entry's `kind:` (else "page"), title from the entry's `title:`
// (else "Test site"), visibility "public", generated slug.
type Options struct {
	Kind       string
	Title      string
	Slug       string
	Visibility string
	Message    string // version message
	// Settings are applied with updateSiteSettings before publishing (e.g. {"tags": ["a"], "comments_enabled": false}).
	Settings map[string]any
}

// Published describes a published site.
type Published struct {
	SiteID        string
	VersionID     string
	BuildID       string
	PublicationID string
	// Pages of the publication (OpenAPI SitePage: id = pag_…, key = WIR page id, slug, title, position, hidden, url).
	Pages []map[string]any
	// Publication is the full publishSite response.
	Publication map[string]any
}

var (
	kindRe  = regexp.MustCompile(`(?m)^\s*kind:\s*([a-z]+)\s*$`)
	titleRe = regexp.MustCompile(`(?m)^\s*title:\s*"((?:[^"\\]|\\.)*)"\s*$`)
)

func entryOf(files map[string]string) string {
	if _, ok := files["main.wview"]; ok {
		return files["main.wview"]
	}
	for p, c := range files {
		if strings.HasSuffix(p, ".wview") {
			return c
		}
	}
	return ""
}

// CreateSite creates a project (createSite with starter blank) and replaces its files; it returns the site id.
func CreateSite(t testing.TB, owner *testkit.User, files map[string]string, opts Options) string {
	t.Helper()
	entry := entryOf(files)
	if opts.Kind == "" {
		opts.Kind = "page"
		if m := kindRe.FindStringSubmatch(entry); m != nil {
			opts.Kind = m[1]
		}
	}
	if opts.Title == "" {
		opts.Title = "Test site"
		if m := titleRe.FindStringSubmatch(entry); m != nil {
			opts.Title = m[1]
		}
	}
	if opts.Visibility == "" {
		opts.Visibility = "public"
	}
	body := map[string]any{"kind": opts.Kind, "title": opts.Title, "visibility": opts.Visibility}
	if opts.Slug != "" {
		body["slug"] = opts.Slug
	}
	var site struct {
		ID string `json:"id"`
	}
	owner.Post("/v1/studio/sites", body).Expect(http.StatusCreated).JSON(&site)
	if _, ok := files["main.wview"]; !ok {
		owner.Delete("/v1/studio/sites/" + site.ID + "/files/main.wview").Expect(http.StatusNoContent)
	}
	PutFiles(t, owner, site.ID, files)
	if len(opts.Settings) > 0 {
		owner.Patch("/v1/studio/sites/"+site.ID, opts.Settings).Expect(http.StatusOK)
	}
	return site.ID
}

// PutFiles writes files into the working copy (putSiteFile, unconditional).
func PutFiles(t testing.TB, owner *testkit.User, siteID string, files map[string]string) {
	t.Helper()
	paths := make([]string, 0, len(files))
	for p := range files {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	for _, p := range paths {
		r := owner.Put("/v1/studio/sites/"+siteID+"/files/"+url.PathEscape(p), map[string]any{"content": files[p]})
		if r.Status != http.StatusOK && r.Status != http.StatusCreated {
			t.Fatalf("sitestest: put %s: %d %s", p, r.Status, r.Body)
		}
	}
}

// SaveVersion saves the working copy (saveVersion) and returns the version id.
func SaveVersion(t testing.TB, owner *testkit.User, siteID, message string) string {
	t.Helper()
	var v struct {
		ID string `json:"id"`
	}
	owner.Post("/v1/studio/sites/"+siteID+"/versions", map[string]any{"message": message}).Expect(http.StatusCreated).JSON(&v)
	return v.ID
}

// PublishVersion publishes a version with confirm: true and fails the test with the compiler diagnostics when the
// publish is rejected.
func PublishVersion(t testing.TB, owner *testkit.User, siteID, versionID string) Published {
	t.Helper()
	r := owner.Post("/v1/studio/sites/"+siteID+"/publish", map[string]any{"version_id": versionID, "confirm": true})
	if r.Status != http.StatusOK {
		t.Fatalf("sitestest: publish %s: %d %s", siteID, r.Status, r.Body)
	}
	pub := r.Map()
	out := Published{SiteID: siteID, VersionID: versionID, Publication: pub}
	out.BuildID, _ = pub["build_id"].(string)
	out.PublicationID, _ = pub["id"].(string)
	if pages, ok := pub["pages"].([]any); ok {
		for _, p := range pages {
			if m, ok := p.(map[string]any); ok {
				out.Pages = append(out.Pages, m)
			}
		}
	}
	return out
}

// PublishFull is Publish returning every id.
func PublishFull(t testing.TB, env *testkit.Env, owner *testkit.User, files map[string]string, opts ...Options) Published {
	t.Helper()
	var o Options
	if len(opts) > 0 {
		o = opts[0]
	}
	_ = env // the owner's client is bound to env; kept in the signature for symmetry with testkit helpers
	siteID := CreateSite(t, owner, files, o)
	ver := SaveVersion(t, owner, siteID, o.Message)
	return PublishVersion(t, owner, siteID, ver)
}

// Publish creates, fills, versions and publishes a site through the real API and the real sandboxed compile, and
// returns the site id and the published build id.
func Publish(t testing.TB, env *testkit.Env, owner *testkit.User, files map[string]string, opts ...Options) (siteID, buildID string) {
	t.Helper()
	p := PublishFull(t, env, owner, files, opts...)
	return p.SiteID, p.BuildID
}

// PublishSample publishes one of the ready-made sources (SampleNames).
func PublishSample(t testing.TB, env *testkit.Env, owner *testkit.User, name string, opts ...Options) Published {
	t.Helper()
	return PublishFull(t, env, owner, Sample(name), opts...)
}
