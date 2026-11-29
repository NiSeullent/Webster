package feed

import (
	"hash/fnv"
	"math"
	"sort"
	"time"
)

// Ranking of the recommendation feed (ADR-0551). Everything here is a pure function of its inputs (candidates, the
// clock and the session seed), so a page is reproducible and tests are deterministic.

// Weights of the blended score S (ADR-0551 §3).
const (
	WeightQuality   = 1.0
	WeightFreshness = 0.6
	WeightInterest  = 0.8
	WeightAffinity  = 0.5
	WeightGraph     = 0.4
	WeightJitter    = 0.05

	// FreshnessHalfLife: F = 2^(-age/half-life).
	FreshnessHalfLife = 48 * time.Hour

	// Bayesian prior of the quality score: score = (E + Alpha·Mu) / (N + Alpha).
	QualityAlpha = 10.0
	QualityMu    = 0.2

	// Diversity caps inside any window of DiversityWindow consecutive items (ADR-0551 §4).
	DiversityWindow = 10
	MaxPerCreator   = 2
	MaxPerKind      = 6
	MaxPerTag       = 5
)

// Counters are the lifetime aggregates of one site (site_stats).
type Counters struct {
	Impressions, Visits, PageViews, Completes, Skips, TotalDwellMs int64
	Reactions, Comments, Bookmarks, Shares, Follows                int64
}

// Engagement is the weighted engagement mass E of ADR-0551 §1.
func Engagement(c Counters) float64 {
	dwell := math.Min(float64(c.TotalDwellMs)/30000.0, 4*float64(c.Visits))
	return float64(c.Completes) + 2*float64(c.Reactions) + 3*float64(c.Comments) + 3*float64(c.Bookmarks) +
		4*float64(c.Shares) + 2*float64(c.Follows) + dwell - 0.5*float64(c.Skips)
}

// QualityScore is the stored site_stats.score: a Bayesian average of engagement per exposure.
func QualityScore(c Counters) float64 {
	n := math.Max(math.Max(float64(c.Impressions), float64(c.Visits)), 0)
	s := (Engagement(c) + QualityAlpha*QualityMu) / (n + QualityAlpha)
	if s < 0 || math.IsNaN(s) {
		return 0
	}
	return s
}

// DayEngagement is the per-day engagement used by the trending score (site_stats_daily).
func DayEngagement(completes, reactions, comments, shares, follows, visits, skips int64) float64 {
	return float64(completes) + 2*float64(reactions) + 3*float64(comments) + 4*float64(shares) + 2*float64(follows) +
		0.2*float64(visits) - 0.5*float64(skips)
}

// TrendingScore = E(today) + 0.5·E(yesterday), never negative.
func TrendingScore(today, yesterday float64) float64 { return math.Max(0, today+0.5*yesterday) }

// Candidate is one site considered for the feed.
type Candidate struct {
	SiteID      string
	OwnerID     string
	Kind        string
	Tags        []string
	PublishedAt time.Time
	Quality     float64 // site_stats.score
	Trending    float64 // site_stats.trending_score
	Interest    float64 // Σ user_interests.weight over the site's tags
	Affinity    float64 // user_affinities.weight for the creator
	Friend      bool
	Following   bool
	Seen        bool // viewed in the last 3 days: ranked after every unseen candidate (backfill)
}

// Ranked is a scored candidate.
type Ranked struct {
	Candidate
	Score  float64
	Reason string
}

// Jitter is a deterministic pseudo-random value in [0,1) for (seed, siteID).
func Jitter(seed, siteID string) float64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(seed))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(siteID))
	return float64(h.Sum64()>>11) / float64(1<<53)
}

// Freshness = 2^(-age/48h), 1 for future timestamps.
func Freshness(published, now time.Time) float64 {
	age := now.Sub(published)
	if age <= 0 {
		return 1
	}
	return math.Pow(2, -float64(age)/float64(FreshnessHalfLife))
}

// Score computes the blended score S of ADR-0551 §3.
func Score(c Candidate, now time.Time, seed string) float64 {
	q := c.Quality / (c.Quality + 1)
	i := 1 - math.Exp(-c.Interest)
	a := 1 - math.Exp(-c.Affinity)
	g := 0.0
	switch {
	case c.Friend:
		g = 1
	case c.Following:
		g = 0.8
	}
	return WeightQuality*q + WeightFreshness*Freshness(c.PublishedAt, now) + WeightInterest*i + WeightAffinity*a +
		WeightGraph*g + WeightJitter*Jitter(seed, c.SiteID)
}

// Reason picks the FeedItem.reason shown to the viewer.
func Reason(c Candidate, now time.Time) string {
	switch {
	case c.Friend:
		return "friend"
	case c.Following:
		return "following"
	case 1-math.Exp(-c.Interest) >= 0.3:
		return "interest"
	case c.Trending >= 1:
		return "trending"
	case now.Sub(c.PublishedAt) <= 72*time.Hour:
		return "fresh"
	case c.Interest > 0:
		return "similar"
	}
	return "trending"
}

// Rank scores and orders the candidates: unseen before seen, then score descending, then site id (total order),
// and finally applies the diversity caps within the unseen and the seen group.
func Rank(cands []Candidate, now time.Time, seed string) []Ranked {
	out := make([]Ranked, 0, len(cands))
	for _, c := range cands {
		out = append(out, Ranked{Candidate: c, Score: Score(c, now, seed), Reason: Reason(c, now)})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Seen != out[j].Seen {
			return !out[i].Seen
		}
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		return out[i].SiteID < out[j].SiteID
	})
	split := len(out)
	for i, r := range out {
		if r.Seen {
			split = i
			break
		}
	}
	return append(Diversify(out[:split]), Diversify(out[split:])...)
}

// Diversify greedily re-orders a ranked list so that no window of DiversityWindow consecutive items holds more than
// MaxPerCreator sites of one creator, MaxPerKind of one kind or MaxPerTag sharing a primary tag. At each position it
// takes the best remaining item that respects the caps; when none does, the one violating the fewest (creator caps
// weigh most), so caps can only be exceeded when the remaining candidates leave no choice.
func Diversify(in []Ranked) []Ranked {
	out := make([]Ranked, 0, len(in))
	rest := append([]Ranked(nil), in...)
	primary := func(r Ranked) string {
		if len(r.Tags) > 0 {
			return r.Tags[0]
		}
		return ""
	}
	for len(rest) > 0 {
		lo := len(out) - (DiversityWindow - 1)
		if lo < 0 {
			lo = 0
		}
		win := out[lo:]
		// The best remaining item that respects every cap; when none does, the one with the lightest violation
		// (creator > kind > tag), ties broken by rank.
		pick, best := 0, -1
		for i, r := range rest {
			owner, kind, tag := 0, 0, 0
			for _, w := range win {
				if w.OwnerID == r.OwnerID {
					owner++
				}
				if w.Kind == r.Kind {
					kind++
				}
				if t := primary(r); t != "" && primary(w) == t {
					tag++
				}
			}
			v := 0
			if owner >= MaxPerCreator {
				v += 4
			}
			if kind >= MaxPerKind {
				v += 2
			}
			if tag >= MaxPerTag {
				v++
			}
			if best < 0 || v < best {
				pick, best = i, v
			}
			if v == 0 {
				break
			}
		}
		out = append(out, rest[pick])
		rest = append(rest[:pick], rest[pick+1:]...)
	}
	return out
}
