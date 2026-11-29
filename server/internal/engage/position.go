package engage

import "strings"

// Fractional ordering keys for collection items (collection_items.position, `^[0-9A-Za-z]{1,32}$`). A key is a base-62
// fraction 0.k (digits 0-9 A-Z a-z in byte order, so SQL compares them with COLLATE "C"); keys never end in '0', so
// there is always room before any key. Moving an item rewrites one row (ADR-0554).

const posDigits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

func digitOf(c byte) int { return strings.IndexByte(posDigits, c) }

// KeyBetween returns a key strictly between a and b ("" = unbounded on that side). Requires a < b when both are set.
func KeyBetween(a, b string) string {
	if b != "" && a >= b {
		// Defensive: corrupted order; place after a.
		b = ""
	}
	return midpoint(a, b)
}

func midpoint(a, b string) string {
	if b != "" {
		// Strip the common prefix (a is padded with '0').
		n := 0
		for n < len(b) {
			ca := byte('0')
			if n < len(a) {
				ca = a[n]
			}
			if ca != b[n] {
				break
			}
			n++
		}
		if n > 0 {
			rest := ""
			if n < len(a) {
				rest = a[n:]
			}
			return b[:n] + midpoint(rest, b[n:])
		}
	}
	da := 0
	if a != "" {
		da = digitOf(a[0])
	}
	db := len(posDigits)
	if b != "" {
		db = digitOf(b[0])
	}
	if db-da > 1 {
		return string(posDigits[(da+db)/2])
	}
	// Adjacent first digits.
	if len(b) > 1 {
		return b[:1]
	}
	rest := ""
	if len(a) > 1 {
		rest = a[1:]
	}
	return string(posDigits[da]) + midpoint(rest, "")
}

// EvenKey returns the i-th of n evenly spaced 4-digit keys (rebalancing).
func EvenKey(i, n int) string {
	const space = 62 * 62 * 62 * 62
	v := (i + 1) * space / (n + 1)
	if v <= 0 {
		v = 1
	}
	b := make([]byte, 4)
	for k := 3; k >= 0; k-- {
		b[k] = posDigits[v%62]
		v /= 62
	}
	s := strings.TrimRight(string(b), "0")
	if s == "" {
		s = "1"
	}
	return s
}
