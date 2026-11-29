package httpx

import (
	"net/url"
	"strings"
)

// OnSiteURL reports whether raw is an absolute http(s) URL on one of the given origins (scheme://host[:port],
// compared exactly, case-insensitively). It is the policy for every URL a client hands the server to send a user
// back to later (payment return URLs, A10 S2 / ADR-0828): no other origin, no other scheme, no userinfo, no
// control characters or backslashes (browsers drop or rewrite those, which turns `/\evil` into `//evil`).
func OnSiteURL(raw string, origins ...string) bool {
	if raw == "" || len(raw) > 2048 || strings.ContainsAny(raw, "\\") {
		return false
	}
	for _, r := range raw {
		if r < 0x21 || r == 0x7f {
			return false
		}
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Host == "" || u.Opaque != "" {
		return false
	}
	got := strings.ToLower(u.Scheme + "://" + u.Host)
	for _, o := range origins {
		if o = strings.ToLower(strings.TrimRight(o, "/")); o != "" && o == got {
			return true
		}
	}
	return false
}

// CheckReturnURL validates an optional return URL field against the deployment's own origins (OnSiteURL):
// 400 validation_failed with the issue at path when it points anywhere else.
func CheckReturnURL(raw *string, path string, origins ...string) error {
	if raw == nil || OnSiteURL(*raw, origins...) {
		return nil
	}
	return ErrInvalidField(path, "origin", "The return URL must be a WEBSTER URL.")
}
