package share

import (
	"encoding/json"
	"net/http"

	"webster/server/internal/platform/config"
	"webster/server/internal/platform/httpx"
)

// AppLinkPaths are the share URL prefixes the apps claim (brief §1; ADR-0705): /s/*, /st/*, /@*, /c/*.
var AppLinkPaths = []string{"/s/*", "/st/*", "/@*", "/c/*"}

// AASA builds the apple-app-site-association document for the configured iOS app ids (nil when none).
func AASA(c *config.Config) map[string]any {
	if len(c.IOSAppIDs) == 0 {
		return nil
	}
	comps := make([]map[string]any, 0, len(AppLinkPaths))
	for _, p := range AppLinkPaths {
		comps = append(comps, map[string]any{"/": p})
	}
	return map[string]any{
		"applinks":       map[string]any{"details": []map[string]any{{"appIDs": c.IOSAppIDs, "components": comps}}},
		"webcredentials": map[string]any{"apps": c.IOSAppIDs},
	}
}

// AssetLinks builds the Digital Asset Links statement list for the configured Android app (nil when none).
func AssetLinks(c *config.Config) []map[string]any {
	if c.AndroidPackage == "" {
		return nil
	}
	fps := c.AndroidCertSHA256
	if fps == nil {
		fps = []string{}
	}
	return []map[string]any{{
		"relation": []string{"delegate_permission/common.handle_all_urls"},
		"target": map[string]any{"namespace": "android_app", "package_name": c.AndroidPackage,
			"sha256_cert_fingerprints": fps},
	}}
}

func writeWellKnown(w http.ResponseWriter, v any) {
	b, _ := json.Marshal(v)
	h := w.Header()
	// Served as application/json without redirects (Apple's CDN and Google's verifier fetch these directly).
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "public, max-age=3600")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(b)
}

func (m *Module) getAASA(w http.ResponseWriter, r *http.Request) {
	doc := AASA(m.d.Config)
	if doc == nil {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	writeWellKnown(w, doc)
}

func (m *Module) getAssetLinks(w http.ResponseWriter, r *http.Request) {
	doc := AssetLinks(m.d.Config)
	if doc == nil {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	writeWellKnown(w, doc)
}
