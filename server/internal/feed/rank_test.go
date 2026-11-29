package feed

import (
	"fmt"
	"testing"
	"time"
)

func TestQualityScore(t *testing.T) {
	base := QualityScore(Counters{})
	if base != QualityMu {
		t.Fatalf("prior: %v", base)
	}
	good := QualityScore(Counters{Impressions: 10, Visits: 10, Completes: 8, Reactions: 4, TotalDwellMs: 600000})
	bad := QualityScore(Counters{Impressions: 10, Visits: 10, Skips: 10})
	if !(good > base && base > bad) || bad < 0 {
		t.Fatalf("ordering: good %v base %v bad %v", good, base, bad)
	}
	// Dwell is capped at 4 units per visit.
	capped := QualityScore(Counters{Visits: 1, TotalDwellMs: 1 << 40})
	if capped != (4+QualityAlpha*QualityMu)/(1+QualityAlpha) {
		t.Fatalf("dwell cap: %v", capped)
	}
	if TrendingScore(-5, 0) != 0 || TrendingScore(2, 2) != 3 {
		t.Fatal("trending")
	}
}

func TestScoreDeterministic(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	c := Candidate{SiteID: "sit_A", OwnerID: "usr_1", Kind: "page", PublishedAt: now.Add(-48 * time.Hour), Quality: 1}
	a, b := Score(c, now, "seed"), Score(c, now, "seed")
	if a != b {
		t.Fatal("not deterministic")
	}
	if Jitter("seed", "sit_A") == Jitter("other", "sit_A") {
		t.Fatal("jitter ignores the seed")
	}
	if f := Freshness(now.Add(-48*time.Hour), now); f < 0.4999 || f > 0.5001 {
		t.Fatalf("half-life: %v", f)
	}
	// Expected value from the ADR-0551 formula.
	want := WeightQuality*0.5 + WeightFreshness*0.5 + WeightJitter*Jitter("seed", "sit_A")
	if d := a - want; d > 1e-9 || d < -1e-9 {
		t.Fatalf("score %v want %v", a, want)
	}
	friend := c
	friend.Friend = true
	if Score(friend, now, "seed")-a < WeightGraph-1e-9 {
		t.Fatal("graph weight")
	}
	if Reason(friend, now) != "friend" || Reason(c, now) != "fresh" {
		t.Fatalf("reasons: %s %s", Reason(friend, now), Reason(c, now))
	}
	old := c
	old.PublishedAt = now.Add(-30 * 24 * time.Hour)
	old.Interest = 1
	if Reason(old, now) != "interest" {
		t.Fatalf("interest reason: %s", Reason(old, now))
	}
}

func TestRankSeenAndDiversity(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	var cands []Candidate
	// Creator usr_a has the 5 best sites; diversity allows at most 2 of them in any window of 10.
	for i := 0; i < 5; i++ {
		cands = append(cands, Candidate{SiteID: fmt.Sprintf("sit_a%d", i), OwnerID: "usr_a", Kind: "page",
			PublishedAt: now, Quality: 10})
	}
	for i := 0; i < 8; i++ {
		cands = append(cands, Candidate{SiteID: fmt.Sprintf("sit_b%d", i), OwnerID: fmt.Sprintf("usr_b%d", i),
			Kind: []string{"portfolio", "business", "profile"}[i%3], PublishedAt: now.Add(-time.Duration(i) * time.Hour)})
	}
	seen := Candidate{SiteID: "sit_seen", OwnerID: "usr_s", Kind: "page", PublishedAt: now, Quality: 100, Seen: true}
	cands = append(cands, seen)
	r1 := Rank(cands, now, "s1")
	r2 := Rank(cands, now, "s1")
	for i := range r1 {
		if r1[i].SiteID != r2[i].SiteID {
			t.Fatal("rank not deterministic")
		}
	}
	if r1[len(r1)-1].SiteID != "sit_seen" {
		t.Fatalf("seen site not backfilled last: %v", r1[len(r1)-1].SiteID)
	}
	if r1[0].OwnerID != "usr_a" || r1[1].OwnerID != "usr_a" {
		t.Fatalf("best creator should lead: %v %v", r1[0].OwnerID, r1[1].OwnerID)
	}
	// While alternatives remain, no window of 10 holds more than 2 sites of one creator.
	for i := 0; i <= 2; i++ { // position 12 is the forced tail (only usr_a left)
		n := 0
		for _, x := range r1[i : i+DiversityWindow] {
			if x.OwnerID == "usr_a" {
				n++
			}
		}
		if n > MaxPerCreator {
			t.Fatalf("window %d holds %d sites of one creator", i, n)
		}
	}
}
