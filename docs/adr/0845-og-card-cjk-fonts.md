# ADR 0845 — Open Graph cards render Hangul (embedded Noto Sans KR subset)

- Status: Accepted
- Date: 2026-11-29
- Amends: ADR-0725 §3 (generated OG card).

## Context

The generated OG card (`GET /v1/og/image`) drew text with the Go fonts only and dropped the **whole title** when one
glyph was missing, so every Korean site got a card with only the wordmark and `@handle`. The faces were also shared
`font.Face` values used concurrently by HTTP handlers, which `golang.org/x/image/font/opentype` does not allow (a data
race, reproduced with `-race`).

## Decision

1. Embed **Noto Sans KR Bold** (SIL OFL 1.1; © Adobe; from npm `@expo-google-fonts/noto-sans-kr@0.4.4`) subset with
   fonttools to Latin, Latin-1, all 11 172 Hangul syllables, Jamo, CJK punctuation, kana, half/full-width forms,
   general punctuation, arrows and geometric shapes, gzip-compressed (1.08 MB) in `server/internal/share/fonts/`
   with `OFL.txt` and a README giving the exact source, checksum and subset command. Parsed once on first use.
2. Text is drawn **per rune** with a fallback chain (Go Bold/Regular → Noto Sans KR). Runes no face covers — CJK
   ideographs (not in the subset, to keep the binary small) and emoji (no colour-font support in x/image) — are
   dropped individually; the rest of the title and subtitle is kept (no tofu, no empty cards).
3. `font.Face` values are created per render (cheap; the parsed `*opentype.Font` is shared and concurrency-safe).

## Consequences

- +1.08 MB in the server binary. Han ideographs and emoji are not drawn on generated cards (documented gap; a
  larger subset or a colour-emoji renderer would be needed).
- Tests: `server/internal/share/cardimg_test.go` (glyph coverage of every Hangul syllable, pixel ink of Korean title
  and subtitle vs a blank render, per-rune fallback, concurrent renders under `-race`).
