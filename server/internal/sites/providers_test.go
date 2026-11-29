package sites_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"webster/server/internal/compile"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/types"
	"webster/server/internal/sites"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
	"webster/server/internal/users"
)

// TestProvidersReplaceBootstrapDefaults: the sites module provides the contracts that internal/bootstrap filled in
// until A07 (ADR-0502).
func TestProvidersReplaceBootstrapDefaults(t *testing.T) {
	env := testkit.Start(t)
	reg := env.Deps.Registry
	for _, want := range []string{"media.SiteResolver ← sites", "users.ProfileSiteValidator ← sites", "compile.Sites ← sites",
		"sites.Reader ← sites", "sites.Publisher ← sites", "compile.Service ← compile", "compile.Reader ← compile"} {
		found := false
		for _, p := range reg.Provided() {
			found = found || p == want
		}
		if !found {
			t.Errorf("registry lacks %q", want)
		}
	}
	if _, ok := kernel.Lookup[media.SiteResolver](reg); !ok {
		t.Fatal("no media.SiteResolver")
	}
	if v, _ := kernel.Lookup[users.ProfileSiteValidator](reg); v == nil {
		t.Fatal("no users.ProfileSiteValidator")
	}

	owner := env.NewUser()
	prof := create(t, owner, map[string]any{"kind": "profile", "title": "Me", "starter": "profile"})["id"].(string)
	page := create(t, owner, map[string]any{"kind": "page", "title": "Page"})["id"].(string)
	owner.Patch("/v1/me/profile", map[string]any{"profile_site_id": prof}).Expect(http.StatusOK)
	owner.Patch("/v1/me/profile", map[string]any{"profile_site_id": page}).ExpectError(400, "validation_failed")

	// sites.Reader for other modules.
	rd, _ := kernel.Lookup[sites.Reader](reg)
	s, err := rd.Get(t.Context(), prof)
	if err != nil || s.Kind != "profile" || s.Ref().OwnerID != owner.ID {
		t.Fatalf("Reader.Get %+v %v", s, err)
	}
	if _, ok, _ := rd.Ref(t.Context(), "sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4"); ok {
		t.Fatal("Ref of unknown site")
	}
	if id, err := rd.ResolveSlug(t.Context(), owner.ID, s.Slug); err != nil || id != prof {
		t.Fatalf("ResolveSlug %s %v", id, err)
	}
	pub := sitestest.PublishSample(t, env, owner, "business")
	pages, err := rd.Pages(t.Context(), pub.SiteID)
	if err != nil || len(pages) != 3 || pages[0].Key != "home" {
		t.Fatalf("Pages %+v %v", pages, err)
	}
	if p, err := rd.PageByID(t.Context(), pages[1].ID); err != nil || p.Key != "contact" {
		t.Fatalf("PageByID %+v %v", p, err)
	}
	if ok, _ := rd.HasForm(t.Context(), pub.BuildID, "newsletter"); !ok {
		t.Fatal("HasForm")
	}
	if ok, _ := rd.HasForm(t.Context(), pub.BuildID, "nope"); ok {
		t.Fatal("HasForm(nope)")
	}
	lst, err := rd.ListPublishedByOwner(t.Context(), owner.ID, nil, nil, types.PageReq{Limit: 1})
	if err != nil || len(lst.Items) != 1 || lst.Items[0].ID != pub.SiteID {
		t.Fatalf("ListPublishedByOwner %+v %v", lst, err)
	}
	many, _ := rd.GetMany(t.Context(), []string{prof, page, "sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4"})
	if len(many) != 2 {
		t.Fatalf("GetMany %d", len(many))
	}
	if v, err := rd.Version(t.Context(), pub.VersionID); err != nil || len(v.Files) != 1 {
		t.Fatalf("Version %+v %v", v, err)
	}
	cr, _ := kernel.Lookup[compile.Reader](reg)
	if man, err := cr.Manifest(t.Context(), pub.BuildID); err != nil || len(man.Forms) != 2 || len(man.Pages) != 3 {
		t.Fatalf("Manifest %+v %v", man, err)
	}
	if u, err := cr.BundleURL(t.Context(), mustBuild(t, cr, pub.BuildID), time.Minute); err != nil || !strings.HasPrefix(u, "http") {
		t.Fatalf("BundleURL %s %v", u, err)
	}
}

func mustBuild(t *testing.T, r compile.Reader, id string) compile.Build {
	t.Helper()
	b, err := r.Get(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// TestModerationRemovalConsumer: moderation.action_applied (remove_content on a site) sets removed_at; the
// reversal clears it.
func TestModerationRemovalConsumer(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, admin := env.NewUser(), env.Admin()
	pub := sitestest.PublishSample(t, env, owner, "profile")
	act := admin.Post("/v1/admin/actions", map[string]any{"action": "remove_content", "target_type": "site",
		"target_id": pub.SiteID, "reason": "test"}).Expect(http.StatusCreated).Map()
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM sites WHERE id = $1 AND removed_at IS NOT NULL`, pub.SiteID) == 1
	}, 20*time.Second, "removed_at not set")
	// Publishing a removed site is refused even for the owner (P-3.1).
	owner.Post("/v1/studio/sites/"+pub.SiteID+"/publish", map[string]any{"version_id": pub.VersionID, "confirm": true}).ExpectError(403, "forbidden")
	admin.Post("/v1/admin/actions/"+act["id"].(string)+"/reverse", map[string]any{"reason": "ok"}).Expect(http.StatusOK)
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM sites WHERE id = $1 AND removed_at IS NULL`, pub.SiteID) == 1
	}, 20*time.Second, "removed_at not cleared")
}

// TestStartersInSyncWithCLITemplates: server/internal/sites/starters is a byte copy of packages/cli/templates.
func TestStartersInSyncWithCLITemplates(t *testing.T) {
	cli := filepath.Join("..", "..", "..", "packages", "cli", "templates")
	ents, err := os.ReadDir(cli)
	if err != nil {
		t.Skip("packages/cli/templates not available")
	}
	n := 0
	for _, e := range ents {
		want, _ := os.ReadFile(filepath.Join(cli, e.Name()))
		got, err := os.ReadFile(filepath.Join("starters", e.Name()))
		if err != nil || !bytes.Equal(got, want) {
			t.Errorf("starters/%s differs from packages/cli/templates/%s (copy it)", e.Name(), e.Name())
		}
		n++
	}
	if own, _ := os.ReadDir("starters"); len(own) != n {
		t.Errorf("starters has %d files, packages/cli/templates %d", len(own), n)
	}
}

// TestSamplesPublish publishes every sitestest sample through the real API and sandboxed compiler.
func TestSamplesPublish(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	want := map[string]int{"business": 3, "portfolio": 2, "profile": 3, "story": 3}
	for _, name := range sitestest.SampleNames() {
		p := sitestest.PublishSample(t, env, owner, name)
		if len(p.Pages) != want[name] || !strings.HasPrefix(p.BuildID, "bld_") || !strings.HasPrefix(p.SiteID, "sit_") {
			t.Errorf("%s: %+v", name, p)
		}
	}
	siteID, buildID := sitestest.Publish(t, env, owner, map[string]string{"main.wview": pageSrc}, sitestest.Options{Visibility: "unlisted", Slug: "custom"})
	s := owner.Get("/v1/studio/sites/" + siteID).Expect(http.StatusOK).Map()
	if s["visibility"] != "unlisted" || s["slug"] != "custom" || s["published_build_id"] != buildID {
		t.Fatalf("Publish options %v", s)
	}
	// Story sample keeps its kind.
	if k := owner.Get("/v1/studio/sites?kind=story").Expect(http.StatusOK).Map()["items"].([]any); len(k) != 1 {
		t.Fatalf("story kind %v", k)
	}
}

// TestDataExport: the sites exporter puts the working copy, versions and the published bundle into the ZIP.
func TestDataExport(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "business")
	submit(env.Client(), pub.SiteID, "contact", pub.BuildID, map[string]any{"name": "x"}).Expect(http.StatusCreated)
	w := &memExport{files: map[string][]byte{}}
	for _, e := range env.Deps.Hooks.Exporters() {
		if e.Name() == "sites" {
			if err := e.ExportUser(context.Background(), owner.ID, w); err != nil {
				t.Fatal(err)
			}
		}
	}
	dir := "sites/" + pub.SiteID + "/"
	for _, p := range []string{"site.json", "files/main.wview", "versions/1.json", "bundle.wvb", "form_submissions.json"} {
		if _, ok := w.files[dir+p]; !ok {
			t.Errorf("export lacks %s (has %v)", p, keys(w.files))
		}
	}
	if _, err := compile.DecodeBundle(w.files[dir+"bundle.wvb"], compile.DecodeOptions{}); err != nil {
		t.Fatal(err)
	}
}

type memExport struct{ files map[string][]byte }

func (m *memExport) WriteJSON(path string, v any) error {
	b, err := json.Marshal(v)
	m.files[path] = b
	return err
}

func (m *memExport) WriteFile(path string, r io.Reader) error {
	b, err := io.ReadAll(r)
	m.files[path] = b
	return err
}

func keys(m map[string][]byte) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

// TestStudioRoutesRequireAuth: every Studio route answers 401 to anonymous callers.
func TestStudioRoutesRequireAuth(t *testing.T) {
	env := testkit.Start(t)
	anon := env.Client()
	s := "/v1/studio/sites/sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4"
	for _, c := range []struct{ method, path string }{
		{"GET", "/v1/studio/sites"}, {"POST", "/v1/studio/sites"}, {"GET", s}, {"PATCH", s}, {"DELETE", s},
		{"POST", s + "/restore"}, {"GET", s + "/files"}, {"GET", s + "/files/main.wview"}, {"PUT", s + "/files/main.wview"},
		{"DELETE", s + "/files/main.wview"}, {"POST", s + "/files/rename"}, {"GET", s + "/assets"}, {"POST", s + "/versions"},
		{"GET", s + "/versions"}, {"GET", s + "/versions/ver_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4"},
		{"POST", s + "/versions/ver_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4/restore"}, {"POST", s + "/publish"}, {"POST", s + "/unpublish"},
		{"GET", s + "/publications"}, {"GET", s + "/pages"}, {"GET", s + "/form-submissions"},
		{"POST", s + "/form-submissions/frm_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4/read"}, {"POST", s + "/builds"}, {"GET", s + "/builds"},
		{"GET", s + "/builds/bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4"}, {"GET", s + "/builds/bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4/bundle"},
	} {
		var body any
		if c.method == "POST" || c.method == "PUT" || c.method == "PATCH" {
			body = map[string]any{}
		}
		r := anon.NoValidate().Do(c.method, c.path, body)
		if r.Status != http.StatusUnauthorized {
			t.Errorf("%s %s: %d", c.method, c.path, r.Status)
		}
	}
}
