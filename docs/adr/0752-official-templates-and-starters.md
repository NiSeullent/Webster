# ADR 0752 — Official templates and component libraries as stdlib modules; template starters

- Status: Accepted
- Date: 2026-11-29
- Owner: A09
- Spec: language.md M-2, §6 (templates), ADR-0101, ADR-0110 (stdlib registry), ADR-0650 (wv CLI)

## Decisions

1. **Package `@webster/templates`** holds the official templates (`templates/<id>.wtemplate`), component libraries
   (`lib/<id>.wcomp`) and one starter site per template (`starters/<id>.wview`), embedded into `src/generated/sources.ts`
   (no file-system access at runtime: browser Studio, Hermes, the self-contained `wv.mjs`).
2. **Module paths** follow language.md M-2: templates are `@webster/templates/<id>`, component libraries are
   `@webster/ui/<id>` (`commerce`, `social`, `content`). `TEMPLATE_STDLIB` registers them with **explicit kinds**
   (`wtemplate`/`wcomp`): the registry infers the kind from the first declaration, and a template file that starts with a
   `type` alias would otherwise be taken for a `.wcomp`.
3. Each template imports one of the ten `@webster/design` themes (distinct per template) and declares site defaults
   (`kind`, `design`); its first page starts with `Section(fill: viewport)` laid out with `justify: between` so the first
   canvas is filled (header row, hero, featured block + NextHint). Data slots carry the content (`products`, `menu`,
   `works`, …), element slots the free-form parts.
4. **Starters.** The ten template ids are additional createSite `starter` values (OpenAPI enum extended) and `wv init
   --template` names. The starter files live in `packages/templates/starters`, with byte copies in `packages/cli/templates`
   and `server/internal/sites/starters` (tests in all three places keep them in sync). A starter marks the template
   argument that carries the site name with `// webster:title`; createSite (server) and `personalizeStarter` (TS) write
   the project title into it as well as into `site { title }`.
5. **Catalog blocks.** Templates with catalog-backed data slots ship their starter with
   `// webster:catalog products|services` … `// webster:end …` around `fill products = []`; the catalog sync
   (ADR-0750 §10) replaces the block in place. The block ends with a blank line before the footer, which is what
   `wv fmt` produces for a trailing comment, so formatted sources round-trip.
6. The `wv` CLI registers `TEMPLATE_STDLIB` with the themes before every command (so the server sandbox compiles sites
   that use the templates); `@webster/cli` depends on `@webster/templates`. The templates package cannot depend on the
   CLI (cycle), so its CLI test runs the built `packages/cli/dist/wv.mjs`.

## Consequences

Template and library sources are versioned with the compiler. Changing a template changes every site that uses it at
its next publish; published builds are immutable.
