# ADR 0844 — `manifest.sourceHash` covers every project source file

- Status: Accepted
- Date: 2026-11-29
- Amends: ADR-0651 §5 (and the known gap in docs/status/A07a.md).

## Context

wir.md §9.4 defines `sourceHash` over **all** project source files. The server keys its compile cache
(`site_builds.source_hash`, `site_versions.source_hash`) on `compile.SourceHash` of all files, but the compiler
computed `manifest.sourceHash` only over the files reachable from the entry. A project with an unused file (a draft
`.wview`, a component library not imported yet) therefore produced bundles whose manifest hash differed from the
build record and the version that produced them, and a changed unused file changed the cache key but not the hash
the bundle reported.

## Decision

The compiler (`compileProject`) hashes every file it is given (`input.files`), reachable or not — exactly the spec
and exactly the server's cache key. The CLI's directory loader already passes only source files
(`.wview/.wcomp/.wdesign/.wtemplate`); the server passes the project's files. "Files actually used" was rejected as
the key: it would need the compiler's import graph on the server before compiling (the cache lookup happens before
the sandbox runs), and an unused file can become used without a change to itself.

## Consequences

- `manifest.sourceHash == site_builds.source_hash == site_versions.source_hash` for every build.
- `manifest.sizes.sources` is the total of all files (as the server's `source_bytes`).
- Tests: `packages/wview-lang/test/compile.test.ts` (unused files change the hash, not the content hash),
  `server/internal/compile/wvb_test.go TestSourceHashMatchesCompiler` (real sandbox, unused files).
