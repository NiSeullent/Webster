package httpx

import "testing"

func TestOnSiteURL(t *testing.T) {
	origins := []string{"https://webster.example", "http://localhost:13013/"}
	good := []string{"https://webster.example/orders", "https://WEBSTER.example/s/x?y=1#z", "http://localhost:13013/",
		"https://webster.example"}
	bad := []string{"", "https://evil.example/", "javascript:alert(1)", "//webster.example/x", "/orders",
		"https://webster.example.evil.example/", "https://user@webster.example/", "https://webster.example:444/",
		"http://webster.example/", "https://webster.example\\@evil.example", "https://webster.example/\t/x",
		" https://webster.example/", "data:text/html,x", "https:webster.example/x", "ftp://webster.example/"}
	for _, u := range good {
		if !OnSiteURL(u, origins...) {
			t.Errorf("%q should be on-site", u)
		}
	}
	for _, u := range bad {
		if OnSiteURL(u, origins...) {
			t.Errorf("%q must not be on-site", u)
		}
	}
	if CheckReturnURL(nil, "/return_url", origins...) != nil {
		t.Error("absent return_url is fine")
	}
	s := "https://evil.example/"
	if e := AsError(CheckReturnURL(&s, "/return_url", origins...)); e == nil || e.Status != 400 {
		t.Errorf("evil return_url: %v", e)
	}
}
