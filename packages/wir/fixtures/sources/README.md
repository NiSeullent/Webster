# Fixture sources (informative)

Plausible Webster View sources for the WIR documents in `../valid/`. They were reconstructed during contract
integration (docs/adr/0001-contract-baseline.md §5) to check that every valid WIR fixture corresponds to a program the
grammar of docs/spec/language.md accepts. They are **not** compiler golden files: the WIR fixtures abridge the design
token tables (design.md D-8.1 requires the complete `base` set), and asset ids are preview-local (`a<N>`).
`packages/conformance` SHOULD turn each directory into a compile test once `packages/wview-lang` exists (expected
output: the WIR fixture with the full resolved design section).

Every directory imports `sunset.wdesign`, the Sunset design of design.md §4.1 (not repeated here).
