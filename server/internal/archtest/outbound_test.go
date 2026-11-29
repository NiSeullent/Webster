package archtest

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// outboundAllowed lists the only non-test files that may open outbound HTTP / socket connections themselves
// (A10 S2, ADR-0829). Everything else that fetches a URL — above all a URL a user chose — must use
// internal/platform/safehttp, which blocks SSRF (private/link-local/loopback/metadata ranges, DNS rebinding,
// redirects). Clients of operator-configured infrastructure (pgx, go-redis, nats, minio, meilisearch) live in their
// vendor SDKs and are not matched here.
var outboundAllowed = map[string]string{
	"platform/safehttp/safehttp.go": "the SSRF-safe client itself",
	"ai/anthropic.go":               "operator-configured AI provider (WEBSTER_AI_BASE_URL), never user input",
	"adapters/push/expo.go":         "operator-configured push relay (WEBSTER_PUSH_EXPO_URL), never user input",
	"adapters/mail/mail.go":         "operator-configured SMTP relay (WEBSTER_MAIL_SMTP_ADDR), never user input",
	"testkit/testkit.go":            "test client of the in-process server",
	"testkit/validate.go":           "test response validation",
}

// outboundCalls are the net/http and net entry points that create outbound connections or requests.
var outboundCalls = map[string]map[string]bool{
	"net/http": {"Get": true, "Post": true, "Head": true, "PostForm": true, "DefaultClient": true, "DefaultTransport": true,
		"NewRequest": true, "NewRequestWithContext": true, "Client": true, "Transport": true},
	"net":                        {"Dial": true, "DialTimeout": true, "DialTCP": true, "DialUDP": true, "DialIP": true, "Dialer": true},
	"github.com/coder/websocket": {"Dial": true},
}

func TestOutboundConnectionsOnlyThroughSafehttp(t *testing.T) {
	root := modulesRoot(t)
	var violations []string
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		rel = filepath.ToSlash(rel)
		if _, ok := outboundAllowed[rel]; ok {
			return nil
		}
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		names := map[string]string{} // local name → import path
		for _, im := range f.Imports {
			p, _ := strconv.Unquote(im.Path.Value)
			if _, watched := outboundCalls[p]; !watched {
				continue
			}
			name := p[strings.LastIndex(p, "/")+1:]
			if im.Name != nil {
				name = im.Name.Name
			}
			names[name] = p
		}
		if len(names) == 0 {
			return nil
		}
		ast.Inspect(f, func(n ast.Node) bool {
			sel, ok := n.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			id, ok := sel.X.(*ast.Ident)
			if !ok {
				return true
			}
			if p, ok := names[id.Name]; ok && outboundCalls[p][sel.Sel.Name] {
				violations = append(violations, rel+": "+id.Name+"."+sel.Sel.Name+" at "+fset.Position(sel.Pos()).String()+
					" — fetch through internal/platform/safehttp (ADR-0829)")
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(violations)
	for _, v := range violations {
		t.Error(v)
	}
}
