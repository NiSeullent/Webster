package share

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strings"

	"webster/server/internal/compile"
	"webster/server/internal/platform/types"
)

// Moderated pages (A9.6): `remove_content` / `hide_content` on a page takes it off every read path for everyone but
// the site owner — listSitePages, getPublicSite.pages and the bundle. The published build is not changed (the owner
// keeps the page, marked `moderated`); non-owners get a derived bundle without the page, re-encoded and verified
// with the same decoder as compiled bundles, whose contentHash getPublicSite reports as build.integrity. A reversal
// clears the flag and the full bundle is served again.

// moderatedPages returns the page ids (pag_…) of siteID that are removed or hidden for anyone but the owner.
func (m *Module) moderatedPages(ctx context.Context, siteID, ownerID string) (map[string]bool, error) {
	ps, err := m.sites.Pages(ctx, siteID)
	if err != nil || len(ps) == 0 {
		return map[string]bool{}, err
	}
	owners := make(map[string]string, len(ps))
	for _, p := range ps {
		owners[p.ID] = ownerID
	}
	// The anonymous viewer: flags hide content from everyone but its owner (P-3.1).
	return m.d.Policy.HiddenContent(ctx, types.Viewer{}, "page", owners)
}

// pageView is what a viewer may see of a site's pages.
type pageView struct {
	pages   []sitePage
	removed map[string]bool // page keys (WIR page ids) withheld from this viewer
}

func (m *Module) pagesFor(ctx context.Context, v types.Viewer, siteID, ownerID string) (pageView, error) {
	out := pageView{removed: map[string]bool{}}
	all, err := m.pagesOf(ctx, siteID)
	if err != nil {
		return out, err
	}
	mod, err := m.moderatedPages(ctx, siteID, ownerID)
	if err != nil {
		return out, err
	}
	owner := v.UserID != "" && v.UserID == ownerID
	out.pages = make([]sitePage, 0, len(all))
	for _, p := range all {
		if mod[p.ID] {
			if !owner {
				out.removed[p.Key] = true
				continue
			}
			t := true
			p.Moderated = &t
		}
		out.pages = append(out.pages, p)
	}
	return out, nil
}

// filteredBundle is a derived bundle without some pages.
type filteredBundle struct {
	data        []byte
	contentHash string
	sha256      string
}

func removedKey(buildID string, removed map[string]bool) string {
	keys := make([]string, 0, len(removed))
	for k := range removed {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return buildID + "|" + strings.Join(keys, ",")
}

// bundleWithout returns the bundle of b without the pages in removed (cached per build and page set).
func (m *Module) bundleWithout(ctx context.Context, b compile.Build, removed map[string]bool) (filteredBundle, error) {
	key := removedKey(b.ID, removed)
	if f, ok := m.filtered.get(key); ok {
		return f, nil
	}
	rc, err := m.builds.OpenBundle(ctx, b)
	if err != nil {
		return filteredBundle{}, err
	}
	raw, err := io.ReadAll(io.LimitReader(rc, compile.MaxBundleBytes+1))
	rc.Close()
	if err != nil {
		return filteredBundle{}, err
	}
	f, err := FilterBundlePages(raw, removed, b.SiteID, b.ID)
	if err != nil {
		return filteredBundle{}, err
	}
	m.filtered.put(key, f)
	return f, nil
}

// errAllPagesRemoved: nothing of the site is left for non-owners.
var errAllPagesRemoved = fmt.Errorf("share: every page of the site is moderated")

// FilterBundlePages re-encodes a verified .wvb without the WIR pages whose ids are in removed: wir.pages,
// manifest.pages, manifest.components/forms (recomputed from what remains), contentHash and sizes.wir. The result is
// canonical JSON, gzip with MTIME 0, and passes compile.DecodeBundle (exported for tests).
func FilterBundlePages(bundle []byte, removed map[string]bool, siteID, buildID string) (filteredBundle, error) {
	zr, err := gzip.NewReader(bytes.NewReader(bundle))
	if err != nil {
		return filteredBundle{}, err
	}
	raw, err := io.ReadAll(io.LimitReader(zr, compile.MaxUncompressedBytes+1))
	if err != nil {
		return filteredBundle{}, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var env map[string]any
	if err := dec.Decode(&env); err != nil {
		return filteredBundle{}, err
	}
	wir, _ := env["wir"].(map[string]any)
	man, _ := env["manifest"].(map[string]any)
	pages, _ := wir["pages"].([]any)
	if wir == nil || man == nil || pages == nil {
		return filteredBundle{}, fmt.Errorf("share: not a bundle envelope")
	}
	kept := make([]any, 0, len(pages))
	manPages := make([]any, 0, len(pages))
	for _, pv := range pages {
		p, _ := pv.(map[string]any)
		id, _ := p["id"].(string)
		if removed[id] {
			continue
		}
		kept = append(kept, pv)
		manPages = append(manPages, map[string]any{"id": id, "title": p["title"]})
	}
	if len(kept) == 0 {
		return filteredBundle{}, errAllPagesRemoved
	}
	wir["pages"] = kept
	man["pages"] = manPages
	comps, forms := map[string]bool{}, map[string]bool{}
	collect := func(el map[string]any) {
		t, _ := el["type"].(string)
		comps[t] = true
		if t != "Form" {
			return
		}
		props, _ := el["props"].(map[string]any)
		id, _ := props["id"].(map[string]any)
		if id != nil && id["k"] == "lit" && id["t"] == "string" {
			if s, ok := id["v"].(string); ok {
				forms[s] = true
			}
		}
	}
	walk(wir["pages"], collect)
	walk(wir["components"], collect)
	man["components"] = sortedKeys(comps)
	// Only ids the decoder accepts as declared forms count (formIDRe); the original manifest is the reference set.
	var keepForms []any
	if orig, ok := man["forms"].([]any); ok {
		for _, f := range orig {
			if s, _ := f.(string); forms[s] {
				keepForms = append(keepForms, s)
			}
		}
	}
	if keepForms == nil {
		keepForms = []any{}
	}
	man["forms"] = keepForms
	wirBytes, err := compile.CanonicalJSON(wir, 300)
	if err != nil {
		return filteredBundle{}, err
	}
	sum := sha256.Sum256(wirBytes)
	contentHash := hex.EncodeToString(sum[:])
	man["contentHash"] = contentHash
	if sizes, ok := man["sizes"].(map[string]any); ok {
		sizes["wir"] = json.Number(fmt.Sprint(len(wirBytes)))
	}
	out, err := compile.CanonicalJSON(env, 300)
	if err != nil {
		return filteredBundle{}, err
	}
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
	if _, err := zw.Write(out); err != nil {
		return filteredBundle{}, err
	}
	if err := zw.Close(); err != nil {
		return filteredBundle{}, err
	}
	data := gz.Bytes()
	if _, err := compile.DecodeBundle(data, compile.DecodeOptions{ExpectSiteID: siteID, ExpectBuildID: buildID,
		ExpectContentHash: contentHash}); err != nil {
		return filteredBundle{}, fmt.Errorf("share: derived bundle does not verify: %w", err)
	}
	bs := sha256.Sum256(data)
	return filteredBundle{data: data, contentHash: contentHash, sha256: hex.EncodeToString(bs[:])}, nil
}

func walk(v any, fn func(el map[string]any)) {
	switch x := v.(type) {
	case []any:
		for _, e := range x {
			walk(e, fn)
		}
	case map[string]any:
		if x["n"] == "el" {
			if _, ok := x["type"].(string); ok {
				fn(x)
			}
		}
		for _, e := range x {
			walk(e, fn)
		}
	}
}

// sortedKeys sorts by UTF-16 code units like the compiler (component names are ASCII, so byte order is the same).
func sortedKeys(set map[string]bool) []any {
	keys := make([]string, 0, len(set))
	for k := range set {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]any, len(keys))
	for i, k := range keys {
		out[i] = k
	}
	return out
}
