# ADR 0100 — Webster View lexical design: newline separators and soft keywords

- Status: accepted (contract phase)
- Owner: language contract (A01)
- Spec: docs/spec/language.md §2.4, §2.8, §2.9

## Context

The brief's example mixes newline-separated members (`site { title: … \n kind: … }`), comma-separated
arguments and records, and element children written side by side on one line (`Heading(level: 1) { name } slot intro`).
Many identifiers that look like keywords are also needed as names (`on open:`, `$event.key`, `target: site`,
`Tabs(index: …)`, record fields called `type`).

## Decision

1. **Newlines** become a single `NL` token only between an *end token* (identifier, literal, `)`, `]`, `}`, `?`, …)
   and a token that is not a *continuation token* (`)`, `]`, `}`, `,`, `.`, binary operators except `-`, `:`, `=`,
   `else`, …) — a Go/Kotlin-style rule decided purely by the previous and next tokens (L-28).
2. `SEP = "," | NL`. Delimited lists need exactly one separator (trailing allowed); bodies (top level, children,
   statement blocks) accept zero or more, so children may be adjacent.
3. Only 11 **hard keywords** (`true false none if else for in on bind import from`) plus reserved future words; all
   other keywords are **soft** and win only in their syntactic positions (L-10).
4. Identifiers are ASCII-only; bidi control characters are rejected everywhere (Trojan Source); non-ASCII whitespace
   outside strings is rejected.

## Consequences

- No ASI-style hazards: a line starting with `(`, `[`, `{` or `-` always starts a new item; opening braces must stay
  on the line of their construct, which the formatter enforces anyway.
- A line must not end with the ternary `?` (it would read as the optional-type suffix); the formatter breaks before `?`.
- Statements contain no top-level commas (`append e to p`, `remove e from p`, `toast e tone t`), so single-statement
  handlers inside argument lists are unambiguous (ADR 0103).
