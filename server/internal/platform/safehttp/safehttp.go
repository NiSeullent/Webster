// Package safehttp is the only way server code may fetch a URL that a user (or user content) chose — link
// previews, media import by URL, webhooks to user endpoints, anything of the kind (A10 S2, ADR-0829). It blocks
// server-side request forgery:
//
//   - only http/https, only ports 80/443 (configurable), no userinfo;
//   - every address the host name resolves to must be public: loopback, private (RFC 1918), CGNAT, link-local
//     (169.254/16 incl. the cloud metadata address, fe80::/10), unique-local fc00::/7, multicast, unspecified,
//     reserved/benchmarking/documentation ranges and IPv4 embedded in IPv6 (mapped, NAT64, 6to4, Teredo) are refused;
//   - DNS rebinding: the dialer connects to the address it vetted (never re-resolves), and a socket-level Control
//     hook re-checks the address actually connected to;
//   - redirects are limited and every hop goes through the same checks;
//   - environment proxies are ignored (a proxy would connect on our behalf without these checks);
//   - responses are size-limited by the caller with ReadLimited.
//
// Operator-configured endpoints (database, S3, Meilisearch, NATS, the AI provider base URL) are trusted
// configuration and do not use this package; internal/archtest enforces that nothing else in the server opens
// outbound HTTP connections.
package safehttp

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// ErrBlocked is returned (wrapped) for every refused destination.
var ErrBlocked = errors.New("safehttp: destination not allowed")

// Options configures a client. The zero value is the production policy.
type Options struct {
	Timeout      time.Duration // whole request, default 10 s
	MaxRedirects int           // default 3; negative = no redirects
	Ports        []int         // default 80, 443
	// Resolve overrides DNS resolution (tests). Default: net.DefaultResolver.
	Resolve func(ctx context.Context, host string) ([]netip.Addr, error)
	// Allow overrides the address policy (tests only; production code never sets it).
	Allow func(netip.Addr) bool
}

var blockedPrefixes = func() []netip.Prefix {
	var out []netip.Prefix
	for _, s := range []string{
		"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
		"192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
		"203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "255.255.255.255/32",
		"::/128", "::1/128", "::ffff:0:0/96", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2001::/32",
		"2001:db8::/32", "2002::/16", "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8",
	} {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}()

// PublicAddr reports whether ip is a globally routable unicast address the server may connect to.
func PublicAddr(ip netip.Addr) bool {
	if !ip.IsValid() {
		return false
	}
	ip = ip.WithZone("")
	if ip.Is4In6() {
		ip = ip.Unmap()
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	for _, p := range blockedPrefixes {
		if p.Contains(ip) {
			return false
		}
	}
	return true
}

// CheckURL validates a user-supplied URL before any network access (scheme, userinfo, port, literal addresses).
func CheckURL(raw string, o Options) (*url.URL, error) {
	if len(raw) > 2048 || strings.ContainsAny(raw, "\\") {
		return nil, fmt.Errorf("%w: malformed URL", ErrBlocked)
	}
	u, err := url.Parse(raw)
	if err != nil || u.Opaque != "" || u.Host == "" {
		return nil, fmt.Errorf("%w: malformed URL", ErrBlocked)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("%w: scheme %q", ErrBlocked, u.Scheme)
	}
	if u.User != nil {
		return nil, fmt.Errorf("%w: userinfo", ErrBlocked)
	}
	if !o.portAllowed(portOf(u)) {
		return nil, fmt.Errorf("%w: port %s", ErrBlocked, portOf(u))
	}
	host := strings.Trim(u.Hostname(), "[]")
	if ip, err := netip.ParseAddr(host); err == nil {
		if !o.allowed(ip) {
			return nil, fmt.Errorf("%w: address %s", ErrBlocked, ip)
		}
		return u, nil
	}
	// Legacy numeric host forms (`0x7f000001`, `2130706433`, `127.1`, `0177.0.0.1`) that some resolvers accept as
	// addresses: a host whose last label is numeric or hex is never a valid DNS name.
	labels := strings.Split(strings.TrimSuffix(host, "."), ".")
	if last := strings.ToLower(labels[len(labels)-1]); numericLabel(last) {
		return nil, fmt.Errorf("%w: numeric host %q", ErrBlocked, host)
	}
	return u, nil
}

func portOf(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	if u.Scheme == "https" {
		return "443"
	}
	return "80"
}

func (o Options) portAllowed(p string) bool {
	n, err := strconv.Atoi(p)
	if err != nil {
		return false
	}
	ports := o.Ports
	if len(ports) == 0 {
		ports = []int{80, 443}
	}
	for _, x := range ports {
		if x == n {
			return true
		}
	}
	return false
}

func (o Options) allowed(ip netip.Addr) bool {
	if o.Allow != nil {
		return o.Allow(ip)
	}
	return PublicAddr(ip)
}

func (o Options) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	if ip, err := netip.ParseAddr(strings.Trim(host, "[]")); err == nil {
		return []netip.Addr{ip}, nil
	}
	if o.Resolve != nil {
		return o.Resolve(ctx, host)
	}
	addrs, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	return addrs, err
}

// dial resolves host once, refuses the connection when ANY address is not allowed (no partial trust in a mixed
// answer), and connects to the vetted address itself — a second DNS answer (rebinding) is never used.
func (o Options) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if !o.portAllowed(port) {
		return nil, fmt.Errorf("%w: port %s", ErrBlocked, port)
	}
	ips, err := o.resolve(ctx, host)
	if err != nil {
		return nil, err
	}
	if len(ips) == 0 {
		return nil, fmt.Errorf("safehttp: %s has no addresses", host)
	}
	for _, ip := range ips {
		if !o.allowed(ip) {
			return nil, fmt.Errorf("%w: %s resolves to %s", ErrBlocked, host, ip)
		}
	}
	d := &net.Dialer{Timeout: 5 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		ap, err := netip.ParseAddrPort(address)
		if err != nil || !o.allowed(ap.Addr()) {
			return fmt.Errorf("%w: connect %s", ErrBlocked, address)
		}
		return nil
	}}
	var last error
	for _, ip := range ips {
		c, err := d.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return c, nil
		}
		last = err
	}
	return nil, last
}

// NewClient returns an http.Client enforcing the policy on every connection and redirect.
func NewClient(o Options) *http.Client {
	timeout := o.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	maxRedirects := o.MaxRedirects
	if maxRedirects == 0 {
		maxRedirects = 3
	}
	tr := &http.Transport{
		Proxy:                  nil,
		DialContext:            o.dial,
		ForceAttemptHTTP2:      true,
		MaxIdleConns:           10,
		IdleConnTimeout:        30 * time.Second,
		TLSHandshakeTimeout:    5 * time.Second,
		ResponseHeaderTimeout:  timeout,
		MaxResponseHeaderBytes: 64 << 10,
	}
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if maxRedirects < 0 || len(via) > maxRedirects {
				return fmt.Errorf("%w: too many redirects", ErrBlocked)
			}
			if _, err := CheckURL(req.URL.String(), o); err != nil {
				return err
			}
			return nil
		},
	}
}

// Get fetches a user-supplied URL with the policy (CheckURL first, then a policy client).
func Get(ctx context.Context, c *http.Client, raw string, o Options) (*http.Response, error) {
	u, err := CheckURL(raw, o)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "WEBSTER-fetch/1.0")
	return c.Do(req)
}

// ReadLimited reads at most limit bytes of r (ErrTooLarge beyond).
func ReadLimited(r io.Reader, limit int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, ErrTooLarge
	}
	return b, nil
}

// ErrTooLarge is returned by ReadLimited.
var ErrTooLarge = errors.New("safehttp: response too large")

func numericLabel(s string) bool {
	if s == "" || strings.HasPrefix(s, "0x") {
		return true
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}
