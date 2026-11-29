// Package archtest enforces the module boundaries of server-modules.md M-1.2 (the "deps linter"):
//
//  1. a module may import another module only through its root package (api.go), never a sub-package;
//  2. a module may only issue SQL against the tables it owns (data-model.md §3).
//
// Exceptions are listed explicitly below with their reason. Stage-B agents: add your tables to tableOwner when you
// add a migration, and never add an exception without an ADR.
package archtest

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// tableOwner maps every table to its module (data-model.md §3).
var tableOwner = map[string]string{
	"users": "users", "profiles": "users", "handle_history": "users", "devices": "users",
	"credentials": "auth", "sessions": "auth",
	"privacy_settings": "privacy", "data_export_requests": "privacy", "deletion_requests": "privacy",
	"idempotency_keys": "platform", "event_outbox": "platform", "processed_events": "platform", "audit_logs": "platform",
	"follows": "social", "friend_requests": "social", "friendships": "social", "blocks": "social", "mutes": "social",
	"sites": "sites", "site_files": "sites", "site_versions": "sites", "site_publications": "sites", "site_pages": "sites",
	"tags": "sites", "site_tags": "sites", "form_submissions": "sites",
	"site_builds":    "compile",
	"ai_suggestions": "ai",
	"assets":         "media",
	"stories":        "stories", "story_views": "stories",
	"comments": "engage", "reactions": "engage", "bookmarks": "engage", "collections": "engage", "collection_items": "engage",
	"notifications": "notify", "notification_settings": "notify", "notification_category_settings": "notify", "activities": "notify",
	"conversations": "dm", "conversation_members": "dm", "messages": "dm", "message_attachments": "dm", "message_requests": "dm",
	"guestbooks": "guestbook", "guestbook_entries": "guestbook",
	"share_links": "share", "share_link_daily": "share",
	"feed_signals": "feed", "site_stats": "feed", "site_stats_daily": "feed", "user_interests": "feed",
	"user_affinities": "feed", "feed_feedback": "feed", "feed_sites": "feed",
	"businesses": "business", "products": "business", "product_variants": "business", "services": "business",
	"inquiries": "business", "booking_requests": "business", "carts": "business", "cart_items": "business",
	"orders": "business", "order_items": "business", "payments": "business", "payment_webhook_events": "business",
	"marketplace_listings": "marketplace", "listing_versions": "marketplace", "acquisitions": "marketplace",
	"listing_installs": "marketplace", "listing_reviews": "marketplace",
	"reports": "moderation", "moderation_actions": "moderation", "user_roles": "moderation", "content_flags": "moderation",
}

// notModules are packages under internal/ that are infrastructure, not feature modules.
var notModules = map[string]bool{"platform": true, "kernel": true, "policy": true, "adapters": true, "app": true,
	"testkit": true, "bootstrap": true, "seed": true, "archtest": true}

// sqlExceptions: "<package dir>|<table>" → reason. Keep this list short.
var sqlExceptions = map[string]string{
	// The default policy.RelationSource reads the social graph read-only until A05 provides its cached Graph.
	"policy/pgsource|follows": "default RelationSource (ADR-0502)", "policy/pgsource|friendships": "default RelationSource (ADR-0502)",
	"policy/pgsource|blocks": "default RelationSource (ADR-0502)", "policy/pgsource|mutes": "default RelationSource (ADR-0502)",
	"policy/pgsource|friend_requests": "default FriendRequestLookup (ADR-0502)",
	// Authentication resolves the account status with the session in one query (hot path of every request).
	"auth|users": "session → account status join in Authenticate/login (ADR-0501)",
	// The user search fallback must honour privacy_settings.searchable (D-5.7) in the same query.
	"users|privacy_settings": "search fallback filters searchable users (ADR-0501)",
	// Platform audit/outbox tables are written through platform packages; processed_events via bus.Once.
}

// platformTables may be touched only through platform packages (bus, audit, idempotency) or bus.Once.
func ownerOf(table string) (string, bool) { o, ok := tableOwner[table]; return o, ok }

var sqlRef = regexp.MustCompile(`(?is)\b(?:FROM|JOIN|INTO|UPDATE|DELETE\s+FROM|TABLE)\s+([a-z_][a-z0-9_]*)`)

func modulesRoot(t *testing.T) string {
	wd, _ := os.Getwd()
	return filepath.Dir(wd) // internal/
}

func TestModuleBoundaries(t *testing.T) {
	root := modulesRoot(t)
	var violations []string
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		parts := strings.Split(filepath.ToSlash(rel), "/")
		top := parts[0]
		if notModules[top] && !(top == "policy" && len(parts) > 2) {
			return nil
		}
		pkgDir := filepath.ToSlash(filepath.Dir(rel))
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, path, nil, parser.ParseComments)
		if err != nil {
			return err
		}
		self := top
		if top == "policy" {
			self = "policy"
		}
		// Rule 1: imports.
		for _, imp := range f.Imports {
			p, _ := strconv.Unquote(imp.Path.Value)
			const prefix = "webster/server/internal/"
			if !strings.HasPrefix(p, prefix) {
				continue
			}
			ip := strings.Split(strings.TrimPrefix(p, prefix), "/")
			if notModules[ip[0]] || ip[0] == self {
				continue
			}
			if len(ip) > 1 {
				violations = append(violations, rel+": imports "+p+" (use the module's root package / api.go)")
			}
		}
		// Rule 2: SQL against other modules' tables (string literals only).
		ast.Inspect(f, func(n ast.Node) bool {
			lit, ok := n.(*ast.BasicLit)
			if !ok || lit.Kind != token.STRING {
				return true
			}
			s, err := strconv.Unquote(lit.Value)
			if err != nil {
				return true
			}
			for _, m := range sqlRef.FindAllStringSubmatch(s, -1) {
				table := strings.ToLower(m[1])
				owner, known := ownerOf(table)
				if !known || owner == self || owner == "platform" {
					continue
				}
				if _, ok := sqlExceptions[pkgDir+"|"+table]; ok {
					continue
				}
				violations = append(violations, rel+": SQL on "+table+" (owned by "+owner+") at "+fset.Position(lit.Pos()).String())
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

// TestTableOwnershipComplete fails when a migration adds a table that has no owner here.
func TestTableOwnershipComplete(t *testing.T) {
	dir := filepath.Join(modulesRoot(t), "..", "migrations")
	files, _ := filepath.Glob(filepath.Join(dir, "*.sql"))
	create := regexp.MustCompile(`(?i)CREATE TABLE (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)`)
	for _, f := range files {
		b, _ := os.ReadFile(f)
		for _, m := range create.FindAllStringSubmatch(string(b), -1) {
			if _, ok := tableOwner[m[1]]; !ok {
				t.Errorf("%s creates table %s: add it to tableOwner in internal/archtest", filepath.Base(f), m[1])
			}
		}
	}
}
