package ai

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// hashContent is the base hash of a file (OpenAPI AiSuggestionFile.base_hash): SHA-256 of the UTF-8 content, hex.
func hashContent(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// splitLines splits after every '\n' so that joining the pieces restores the text exactly.
func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	out := strings.SplitAfter(s, "\n")
	if out[len(out)-1] == "" {
		out = out[:len(out)-1]
	}
	return out
}

// hunk is one change of base → other: base lines [bs, be) are replaced by other lines [os, oe).
type hunk struct{ bs, be, os, oe int }

// diffHunks returns the change hunks of a → b (longest common subsequence on lines). Sources are bounded (512 KiB
// per file), and the common prefix/suffix is trimmed first, so the quadratic table only spans the changed middle.
func diffHunks(a, b []string) []hunk {
	pre := 0
	for pre < len(a) && pre < len(b) && a[pre] == b[pre] {
		pre++
	}
	suf := 0
	for suf < len(a)-pre && suf < len(b)-pre && a[len(a)-1-suf] == b[len(b)-1-suf] {
		suf++
	}
	am, bm := a[pre:len(a)-suf], b[pre:len(b)-suf]
	if len(am) == 0 && len(bm) == 0 {
		return nil
	}
	if len(am) == 0 || len(bm) == 0 || len(am)*len(bm) > 4_000_000 {
		return []hunk{{pre, pre + len(am), pre, pre + len(bm)}}
	}
	n, m := len(am), len(bm)
	lcs := make([][]int32, n+1)
	for i := range lcs {
		lcs[i] = make([]int32, m+1)
	}
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if am[i] == bm[j] {
				lcs[i][j] = lcs[i+1][j+1] + 1
			} else if lcs[i+1][j] >= lcs[i][j+1] {
				lcs[i][j] = lcs[i+1][j]
			} else {
				lcs[i][j] = lcs[i][j+1]
			}
		}
	}
	var out []hunk
	i, j := 0, 0
	open := false
	var cur hunk
	flush := func() {
		if open {
			cur.be, cur.oe = pre+i, pre+j
			out = append(out, cur)
			open = false
		}
	}
	for i < n || j < m {
		switch {
		case i < n && j < m && am[i] == bm[j]:
			flush()
			i, j = i+1, j+1
		case j < m && (i == n || lcs[i][j+1] >= lcs[i+1][j]):
			if !open {
				cur, open = hunk{bs: pre + i, os: pre + j}, true
			}
			j++
		default:
			if !open {
				cur, open = hunk{bs: pre + i, os: pre + j}, true
			}
			i++
		}
	}
	flush()
	return out
}

// overlaps reports whether two changes of the same base conflict: they share base lines, start at the same point
// (two insertions there, or an insertion where the other side rewrites), or one inserts inside the other's range.
func overlaps(x, y hunk) bool {
	switch {
	case x.bs == y.bs:
		return true
	case x.bs < y.be && y.bs < x.be:
		return true
	case x.bs == x.be && y.bs < x.bs && x.bs < y.be, y.bs == y.be && x.bs < y.bs && y.bs < x.be:
		return true
	}
	return false
}

// merge3 applies base → theirs onto ours (a line-based three-way merge). ok is false when a change of theirs
// overlaps a change of ours (identical changes on both sides are not a conflict).
func merge3(base, ours, theirs string) (string, bool) {
	if ours == base {
		return theirs, true
	}
	if theirs == base || theirs == ours {
		return ours, true
	}
	b, o, t := splitLines(base), splitLines(ours), splitLines(theirs)
	ho, ht := diffHunks(b, o), diffHunks(b, t)
	var out strings.Builder
	pos := 0 // next base line to copy
	i, j := 0, 0
	emit := func(lines []string) {
		for _, l := range lines {
			out.WriteString(l)
		}
	}
	for i < len(ho) || j < len(ht) {
		if i < len(ho) && j < len(ht) && overlaps(ho[i], ht[j]) {
			if ho[i].bs == ht[j].bs && ho[i].be == ht[j].be && strings.Join(o[ho[i].os:ho[i].oe], "") == strings.Join(t[ht[j].os:ht[j].oe], "") {
				emit(b[pos:ho[i].bs])
				emit(o[ho[i].os:ho[i].oe])
				pos = ho[i].be
				i, j = i+1, j+1
				continue
			}
			return "", false
		}
		useOurs := j >= len(ht) || (i < len(ho) && ho[i].bs < ht[j].bs)
		var h hunk
		var src []string
		if useOurs {
			h, src = ho[i], o
			i++
		} else {
			h, src = ht[j], t
			j++
		}
		emit(b[pos:h.bs])
		emit(src[h.os:h.oe])
		pos = h.be
	}
	emit(b[pos:])
	return out.String(), true
}
