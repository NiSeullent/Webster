package ai

import (
	"strings"
	"testing"
)

func TestMerge3(t *testing.T) {
	base := "a\nb\nc\nd\ne\n"
	cases := []struct {
		name, ours, theirs, want string
		ok                       bool
	}{
		{"only theirs", base, "a\nb\nX\nd\ne\n", "a\nb\nX\nd\ne\n", true},
		{"only ours", "a\nY\nc\nd\ne\n", base, "a\nY\nc\nd\ne\n", true},
		{"disjoint edits", "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nE\n", "A\nb\nc\nd\nE\n", true},
		{"theirs inserts, ours edits elsewhere", "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nnew\ne\n", "A\nb\nc\nd\nnew\ne\n", true},
		{"same change both sides", "a\nb\nZ\nd\ne\n", "a\nb\nZ\nd\ne\n", "a\nb\nZ\nd\ne\n", true},
		{"same line differently", "a\nb\nO\nd\ne\n", "a\nb\nT\nd\ne\n", "", false},
		{"two inserts at one point", "a\nb\nO\nc\nd\ne\n", "a\nb\nT\nc\nd\ne\n", "", false},
		{"insert inside rewritten range", "a\nR\nR\ne\n", "a\nb\nc\nT\nd\ne\n", "", false},
		{"no trailing newline", "A\nb\nc\nd\ne", "a\nb\nc\nd\nE", "", false},
	}
	for _, tc := range cases {
		got, ok := merge3(base, tc.ours, tc.theirs)
		if ok != tc.ok || (ok && got != tc.want) {
			t.Errorf("%s: merge3 = %q, %v; want %q, %v", tc.name, got, ok, tc.want, tc.ok)
		}
	}
}

func TestMerge3KeepsUserEditOnAddedSection(t *testing.T) {
	base := "webster 1.0\n\npage home \"Home\" {\n  Section {\n    Heading(level: 1) { \"A\" }\n  }\n}\n"
	ours := strings.Replace(base, `"A"`, `"B"`, 1)
	theirs := strings.Replace(base, "  }\n}\n", "  }\n  Section {\n    Heading(level: 2) { \"Products\" }\n  }\n}\n", 1)
	got, ok := merge3(base, ours, theirs)
	if !ok || !strings.Contains(got, `"B"`) || strings.Contains(got, `"A"`) || !strings.Contains(got, `"Products"`) {
		t.Fatalf("merge3 = %q, %v", got, ok)
	}
}

func TestStaleFiles(t *testing.T) {
	h := hashContent("x")
	s := Suggestion{Files: []SuggestionFile{
		{Path: "main.wview", Change: "modified", BaseHash: &h},
		{Path: "new.wcomp", Change: "added"},
		{Path: "legacy.wview", Change: "modified"},
	}}
	if got := staleFiles(s, map[string]string{"main.wview": h}); len(got) != 0 {
		t.Fatalf("fresh: %v", got)
	}
	if got := staleFiles(s, map[string]string{"main.wview": hashContent("y"), "new.wcomp": h}); strings.Join(got, ",") != "main.wview,new.wcomp" {
		t.Fatalf("stale: %v", got)
	}
	if got := staleFiles(s, map[string]string{}); strings.Join(got, ",") != "main.wview" {
		t.Fatalf("missing: %v", got)
	}
}
