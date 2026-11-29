package share_test

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"testing"

	"webster/server/internal/platform/config"
	"webster/server/internal/share"
)

// TestAppAssociationMatchesMobileApp ties the association files to the Expo app (apps/mobile/app.config.ts): the
// paths the server claims for the iOS app equal the app's LINK_PREFIXES (+ "*"), the Android statement names the app's
// package, and the AASA appID suffix is the app's bundle identifier. Device-side verification (Apple's CDN, Google's
// verifier) cannot run in this environment.
func TestAppAssociationMatchesMobileApp(t *testing.T) {
	src, err := os.ReadFile("../../../apps/mobile/app.config.ts")
	if err != nil {
		t.Skipf("apps/mobile not available: %v", err)
	}
	s := string(src)
	bundle := regexp.MustCompile(`bundleIdentifier:\s*'([^']+)'`).FindStringSubmatch(s)
	pkg := regexp.MustCompile(`package:\s*'([^']+)'`).FindStringSubmatch(s)
	prefixes := regexp.MustCompile(`LINK_PREFIXES = \[([^\]]+)\]`).FindStringSubmatch(s)
	if bundle == nil || pkg == nil || prefixes == nil {
		t.Fatal("could not read bundleIdentifier / package / LINK_PREFIXES from app.config.ts")
	}
	var want []string // "/s/" → "/s/*", "/@" → "/@*"
	for _, p := range regexp.MustCompile(`'([^']+)'`).FindAllStringSubmatch(prefixes[1], -1) {
		want = append(want, p[1]+"*")
	}
	if strings.Join(want, ",") != strings.Join(share.AppLinkPaths, ",") {
		t.Fatalf("app link paths: server %v, app %v", share.AppLinkPaths, want)
	}

	c := &config.Config{IOSAppIDs: []string{"ABCDE12345." + bundle[1]}, AndroidPackage: pkg[1], AndroidCertSHA256: []string{"AA:BB"}}
	b, _ := json.Marshal(share.AASA(c))
	if !strings.Contains(string(b), `"appIDs":["ABCDE12345.`+bundle[1]+`"]`) || !strings.Contains(string(b), `{"/":"/@*"}`) {
		t.Fatalf("aasa: %s", b)
	}
	al, _ := json.Marshal(share.AssetLinks(c))
	if !strings.Contains(string(al), `"package_name":"`+pkg[1]+`"`) || !strings.Contains(string(al), `"delegate_permission/common.handle_all_urls"`) {
		t.Fatalf("assetlinks: %s", al)
	}
	if share.AASA(&config.Config{}) != nil || share.AssetLinks(&config.Config{}) != nil {
		t.Fatal("unconfigured apps must not be advertised")
	}
}
