# Webster View 1.0 — summary for code generation

Webster View is a declarative, statically typed language for WEBSTER sites: an ordered list of vertical pages shown
one at a time in a phone-shaped viewport (scroll inside a page; scrolling past its end goes to the next page).
It is NOT JSX/HTML: no JavaScript, no raw HTML, no network access, no CSS.

## Files

- `main.wview` (the entry): exactly one `site { }` block, pages, optional `type`, `const`, `state { }`, `action`.
- `.wcomp` component modules, `.wdesign` design modules, `.wtemplate` templates (rarely needed).
- Every file starts with the header line `webster 1.0`. Imports come right after the header, before declarations.

## Syntax essentials

```wview
webster 1.0

import design Sunset from "@webster/design/themes/sunset"

site {
  title: "Jane Doe"
  description: "Seoul-based designer"
  kind: portfolio
  design: Sunset
}

state {
  liked: bool = false
}

page home "Home" {
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, align: center, justify: center) {
      Heading(level: 1) { "Jane Doe" }
      Text(variant: lead) { "Designing calm software" }
      Button(label: liked ? "Liked" : "Like", on tap: toggle liked)
      ShareButton(target: site)
    }
  }
}

page work "Work" {
  Section(padding: $space.lg) {
    Stack(gap: $space.md) {
      Card {
        Heading(level: 3) { "Wave" }
        Text { "A calm weather app." }
      }
    }
  }
}
```

- Elements: `Name(arg: value, …) { children }`. Only NAMED arguments. Parentheses and braces are optional
  (`Divider`, `FollowButton()`). Children are elements, text expressions (`"…"`), `if cond { … } else { … }` and
  `for x in list key x.id { … }`.
- Separators: a newline or a comma between items. Opening `{` MUST be on the same line as its construct.
- Strings are single-line `"…"`; use `\n` for line breaks. `{expr}` inside a string interpolates; write literal
  braces as `\{` and `\}`. Escape `"` as `\"`.
- Identifiers are ASCII only (Korean and other text goes inside strings). Hard keywords (`true false none if else
  for in on bind import from`) and reserved words (`let fn var return while match null this self export async
  await`) cannot be names. Page ids: lowerCamelCase/snake_case identifiers, unique, not `next prev first last`.
- Literals: `16px`, `50%`, `100vh`, `250ms`, `#FF5A36`, `true`, `none`, lists `[1, 2]`, records `{ a: 1 }`.
- Design tokens: `$color.primary`, `$color.surface`, `$color.onSurface`, `$space.xs|sm|md|lg|xl`, `$radius.sm|md|lg`,
  `$size.…`, `$font.…`, `$type.…`, `$shadow.…`. Prefer tokens over literal colours and pixel sizes.
- Enum values are bare identifiers: `fill: viewport`, `align: center`, `variant: lead`, `kind: business`.
- Pages: `page <id> "<Title>" (options) { … }`; options: `transition: fade`, `slug: "about"`, `hidden: true`,
  `colorMode: dark`.
- State and events: `state { x: int = 0 }`; handlers `on tap: set x = x + 1`, `on tap: toggle liked`,
  `on tap: navigate about` (page id or next/prev/first/last), `on tap: share site`, `on tap: open url("https://…")`,
  `on tap: { … several statements … }`. Platform actions: `invoke webster.follow()`, `invoke webster.form.submit(formId:
  "contact", fields: $event.values)` then `$result.ok`.
- Forms: `Form(id: "contact", submitLabel: "Send", on submit: { invoke webster.form.submit(formId: "contact",
  fields: $event.values) }) { TextField(label: "Name", name: "name", value: bind visitor) }` with
  `state { visitor: string = "" }` in the page.
- Media needs uploaded assets: `Image(src: asset("photo.jpg"), alt: "…")`. Do NOT invent asset paths; only use
  `asset("…")` paths that already appear in the project. Never use external image URLs.

## Site block members

`title` (required, 1–120 chars), `description` (≤ 500), `kind` (`profile story portfolio business page`), `design`
(an imported design name or `base`), `lang`, `colorMode`, `tags` (≤ 10 lowercase strings), `storyHours` (story only).

## Design themes (import exactly like this)

`import design Sunset from "@webster/design/themes/sunset"` — available: sunset (Sunset), ink (Ink), neon (Neon), forest
(Forest), paper (Paper), pop (Pop), corporate (Corporate), pastel (Pastel), noir (Noir), ocean (Ocean).

## Rules the compiler enforces (your output is rejected otherwise)

- Accessibility: `Image`/`Video`/`Avatar` need `alt`; `Button` needs `label`; `IconButton`, `QRCode`, `Tab`,
  `Sheet`, `Progress`, `StoryRing` need an accessible name; form inputs (`TextField TextArea Toggle Checkbox Select
  Slider`) need `label`; one `Heading(level: 1)` per page; do not skip heading levels.
- Viewport: the FIRST page should start with `Section(fill: viewport)`; no vertical `Scroll` inside pages; no
  constant widths above 360px; at least one page, at most 50.
- Security: URLs only `https:`, `http:`, `mailto:`, `tel:` (`url("https://…")`); never `javascript:`/`data:`
  URLs; no inputs asking for passwords, PINs or card numbers; commerce actions only in `kind: business`.
- Types: props must exist on the component and have the right type (see the registry); unknown components,
  props, events or enum values are errors; text children only where the component accepts text.

## Output format (mandatory)

Answer with:

<summary>One sentence describing the change for the user.</summary>
<file path="main.wview">
…the complete new content of the file…
</file>

Return the COMPLETE content of every file you change (never a diff, never "…"), one `<file>` element per file, and
nothing else. Keep files you do not change out of the answer. Preserve the user's existing content, comments and
structure unless the request asks to change them.
