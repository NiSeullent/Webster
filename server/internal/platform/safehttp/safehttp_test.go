package safehttp

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"testing"
)

func TestPublicAddr(t *testing.T) {
	blocked := []string{"127.0.0.1", "127.9.9.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
		"169.254.169.254", "100.64.0.1", "0.0.0.0", "0.1.2.3", "224.0.0.1", "255.255.255.255", "198.18.0.1",
		"192.0.0.170", "::1", "::", "fe80::1", "fd00::1", "fc00::1", "ff02::1", "::ffff:127.0.0.1",
		"::ffff:169.254.169.254", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:0:4136:e378:8000:63bf:3fff:fdd2",
		"fe80::1%eth0"}
	public := []string{"1.1.1.1", "8.8.8.8", "93.184.215.14", "172.32.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e"}
	for _, s := range blocked {
		if PublicAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s must be blocked", s)
		}
	}
	for _, s := range public {
		if !PublicAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s must be allowed", s)
		}
	}
}

func TestCheckURL(t *testing.T) {
	for _, u := range []string{"file:///etc/passwd", "gopher://x", "ftp://example.com/", "http://user:pw@example.com/",
		"http://127.0.0.1/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://example.com:22/",
		"http://0x7f000001/", "http://2130706433/", "http://127.1/", "http://0177.0.0.1/", "javascript:alert(1)", "http:example.com", "http://example.com\\@127.0.0.1/",
		"http://[::ffff:127.0.0.1]/"} {
		if _, err := CheckURL(u, Options{}); err == nil {
			t.Errorf("%s accepted", u)
		}
	}
	if _, err := CheckURL("https://example.com/a?b=1", Options{}); err != nil {
		t.Fatal(err)
	}
}

func listenOn(t *testing.T, ip string, h http.Handler) (*httptest.Server, string) {
	t.Helper()
	l, err := net.Listen("tcp", ip+":0")
	if err != nil {
		t.Skipf("cannot listen on %s: %v", ip, err)
	}
	s := httptest.NewUnstartedServer(h)
	s.Listener.Close()
	s.Listener = l
	s.Start()
	t.Cleanup(s.Close)
	return s, strconv.Itoa(l.Addr().(*net.TCPAddr).Port)
}

// The production policy refuses the loopback server outright, also through a name that resolves to it.
func TestBlocksLoopbackAndRebinding(t *testing.T) {
	_, port := listenOn(t, "127.0.0.1", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("secret")) }))
	n, _ := strconv.Atoi(port)
	o := Options{Ports: []int{n}}
	c := NewClient(o)
	for _, u := range []string{"http://127.0.0.1:" + port + "/", "http://localhost:" + port + "/"} {
		if _, err := Get(context.Background(), c, u, o); !errors.Is(err, ErrBlocked) {
			t.Errorf("%s: %v", u, err)
		}
	}
	// DNS rebinding: a "public" name whose answer is internal — refused at dial time.
	o.Resolve = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	c = NewClient(o)
	if _, err := Get(context.Background(), c, "http://rebind.example:"+port+"/", o); !errors.Is(err, ErrBlocked) {
		t.Errorf("rebinding: %v", err)
	}
	// A mixed answer (public + internal) is refused as a whole.
	o.Resolve = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.215.14"), netip.MustParseAddr("10.0.0.1")}, nil
	}
	c = NewClient(o)
	if _, err := Get(context.Background(), c, "http://mixed.example:"+port+"/", o); !errors.Is(err, ErrBlocked) {
		t.Errorf("mixed answer: %v", err)
	}
}

// Redirects are re-checked: an allowed first hop cannot bounce the fetch to an internal address. The test treats
// 127.0.0.1 as "public" and 127.0.0.2 as internal.
func TestRedirectToInternalIsBlocked(t *testing.T) {
	_, ip2port := listenOn(t, "127.0.0.2", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("internal")) }))
	pub, pubPort := listenOn(t, "127.0.0.1", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			_, _ = w.Write([]byte("public"))
		case "/to-ok":
			http.Redirect(w, r, "/ok", http.StatusFound)
		case "/to-internal-name":
			http.Redirect(w, r, "http://internal.example:"+ip2port+"/", http.StatusFound)
		default:
			http.Redirect(w, r, "http://127.0.0.2:"+ip2port+"/", http.StatusFound)
		}
	}))
	_ = pub
	p1, _ := strconv.Atoi(pubPort)
	p2, _ := strconv.Atoi(ip2port)
	o := Options{Ports: []int{p1, p2}, Allow: func(ip netip.Addr) bool { return ip == netip.MustParseAddr("127.0.0.1") },
		Resolve: func(_ context.Context, host string) ([]netip.Addr, error) {
			if host == "internal.example" {
				return []netip.Addr{netip.MustParseAddr("127.0.0.2")}, nil
			}
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		}}
	c := NewClient(o)
	res, err := Get(context.Background(), c, "http://public.example:"+pubPort+"/to-ok", o)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := ReadLimited(res.Body, 100)
	res.Body.Close()
	if string(b) != "public" {
		t.Fatalf("body %q", b)
	}
	for _, p := range []string{"/to-internal", "/to-internal-name"} {
		if _, err := Get(context.Background(), c, "http://public.example:"+pubPort+p, o); !errors.Is(err, ErrBlocked) {
			t.Errorf("%s: %v", p, err)
		}
	}
	// Too many redirects.
	o.MaxRedirects = -1
	c = NewClient(o)
	if _, err := Get(context.Background(), c, "http://public.example:"+pubPort+"/to-ok", o); err == nil || !strings.Contains(err.Error(), "redirect") {
		t.Errorf("no-redirect policy: %v", err)
	}
}

func TestReadLimited(t *testing.T) {
	if _, err := ReadLimited(strings.NewReader("12345"), 4); !errors.Is(err, ErrTooLarge) {
		t.Fatal(err)
	}
	if b, err := ReadLimited(strings.NewReader("1234"), 4); err != nil || string(b) != "1234" {
		t.Fatal(b, err)
	}
}
