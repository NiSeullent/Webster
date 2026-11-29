# Webster View Language Specification 1.0

Status: **normative**. Version: language `1.0`, WIR `1.0`.
Owner: language contract (A01). Related specs: [wir.md](./wir.md) (compiler output), [components.md](./components.md)
(system components), [design.md](./design.md) (design semantics), [runtime.md](./runtime.md) (execution host),
[viewport.md](./viewport.md) (paging). Architecture brief: [00-brief.md](./00-brief.md) §4.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, MAY are to be interpreted as in RFC 2119.
"The compiler" means any conforming implementation of this specification (reference: `packages/wview-lang`).
"Error" diagnostics make compilation fail; "warning" and "info" diagnostics do not.

---

## 1. Overview

Webster View is a declarative, statically typed language for authoring **sites**: ordered lists of vertical pages
rendered by the WEBSTER runtime on Web, iOS and Android. It is not JSX/HTML: there is no user JavaScript, no raw
HTML, no arbitrary network access. All side effects go through a closed set of statements (§7.6).

### 1.1 File kinds

| Extension | Kind | Contents |
|---|---|---|
| `.wview` | site module | exactly one `site` block, pages, site state/consts/actions, local components, template fills |
| `.wcomp` | component module | components, type aliases, constants |
| `.wdesign` | design module | one or more `design` declarations (semantics: design.md) |
| `.wtemplate` | template module | one or more `template` declarations, type aliases |

A **project** is the set of source files reachable from exactly one *entry* `.wview` file through imports, plus the
uploaded assets. The compiler compiles one project into one WIR document.

### 1.2 A complete example

The example of 00-brief.md §4 is a valid `.wview` file under this grammar. It is reproduced, with the
`cards.wcomp` and `sunset.wdesign` it imports, in Appendix A, and is part of the conformance suite.

---

## 2. Lexical structure

### 2.1 Source text

- **L-1** Source files MUST be UTF-8 (RFC 3629). Ill-formed UTF-8 (overlong forms, surrogates, truncated sequences)
  is `WV1011`. A leading U+FEFF (BOM) is ignored.
- **L-2** Line terminators are LF, CR LF and lone CR; each counts as one line break. Positions in diagnostics are
  1-based lines, 1-based columns counted in Unicode code points, and 0-based UTF-8 byte offsets.
- **L-3** Whitespace between tokens is U+0020 SPACE and U+0009 TAB only. Any other character in C0/C1 control
  ranges (except line terminators), U+00A0, U+2000–U+200B, U+2028, U+2029, U+3000, U+FEFF (not leading) outside
  string literals and comments is `WV1012`.
- **L-4** Bidirectional control characters U+202A–U+202E and U+2066–U+2069 are `WV1013` **anywhere**, including
  inside strings and comments ("Trojan Source"). Inside strings they may be written as `\u{…}` escapes.
- **L-5** Source size and identifier length limits are in §13.

### 2.2 Comments

```
line_comment  = "//" { any character except a line terminator } ;
block_comment = "/*" { any character } "*/" ;          (* does not nest *)
```

Comments are whitespace. An unterminated block comment is `WV1003`. A line break inside a block comment counts
as a line break for §2.8. Comments are preserved by the formatter (§16).

### 2.3 Identifiers

```
ident = ( letter | "_" ) { letter | digit | "_" } ;
letter = "A"…"Z" | "a"…"z" ;   digit = "0"…"9" ;
```

- **L-6** Identifiers are **ASCII only**. A non-ASCII character outside a string or comment is `WV1001`
  (this also prevents homoglyph spoofing of names).
- **L-7** Identifiers are case-sensitive. By convention (WV3040, warning when violated): components and types are
  `PascalCase`; values, state, actions, events, slots, pages and props are `lowerCamelCase` or `snake_case`.
- **L-8** In child position (§5.6), an identifier whose first character is an uppercase ASCII letter always starts an
  element, never an expression.
- **L-9** As a special case, the exact character sequence `cubic-bezier` immediately followed by `(` is one
  identifier token. It is legal only in `.wdesign` `motion` values (design.md §3.1); elsewhere it is `WV3001`.

### 2.4 Keywords

**Hard keywords** are reserved everywhere and cannot be used as identifiers (`WV2001`), except as *member
names* after `.`/`?.`, as *argument/field/record keys* before `:`, and as *event names* after `on`:

```
true  false  none  if  else  for  in  on  bind  import  from
```

**Reserved words** (hard; reserved for future versions; use is `WV2001` with a hint):

```
let  fn  var  return  while  match  null  this  self  export  async  await
```

`null` additionally carries the hint "use `none`".

**Soft keywords** are ordinary identifiers that have keyword meaning only in the syntactic positions shown in
the grammar (§3). They can be used as names elsewhere, with the restrictions of §9.6:

```
webster  type  const  state  action  event  slot  fill  page  site  component  design  template
extends  mode  set  toggle  append  remove  navigate  open  share  copy  toast  emit  call  invoke
to  at  key  index  as  tone  next  prev  first  last  story  url
```

Rule **L-10 (soft keyword precedence)**: where the grammar allows both a soft-keyword construct and an expression
or name (e.g. a child item starting with `slot`, or a statement starting with `open`), the keyword construct wins.

### 2.5 Literals

#### 2.5.1 Numbers

```
int_lit   = "0" | nonzero { [ "_" ] digit } ;
nonzero   = "1"…"9" ;
float_lit = int_lit "." digit { [ "_" ] digit } [ exponent ] | int_lit exponent ;
exponent  = ( "e" | "E" ) [ "+" | "-" ] digit { digit } ;
```

- **L-11** Leading zeros (`007`), a trailing or leading dot (`1.`, `.5`), `_` not between digits, and hexadecimal
  numbers are `WV1006`. Numbers have no sign; `-` is the unary operator.
- **L-12** An `int` literal MUST be ≤ 2^53 − 1 (`WV1014`). A `float` literal MUST be finite after IEEE-754 binary64
  rounding (`WV1014`).
- **L-13** Immediately after a `.` or `?.` token, a digit sequence is lexed as an `int_lit` only (so `$shadow.card.0.color`
  lexes as `… . 0 . color`).

#### 2.5.2 Dimensions, durations, angles

A number immediately followed (no whitespace) by a unit suffix forms one token:

```
dimension_lit = number ( "px" | "%" | "vw" | "vh" | "svh" | "fr" | "em" ) ;   (* type length *)
duration_lit  = number ( "ms" | "s" ) ;                                         (* type duration *)
angle_lit     = number "deg" ;                                                  (* type angle *)
number        = int_lit | float_lit ;
```

- **L-14** Any other letters directly after a number (`2x`, `10pt`, `1rem`) are `WV1008`.
- **L-15** `em` is accepted only for `tracking` inside `type` tokens of `.wdesign` files, and `fr` only in Grid track
  props that declare it; elsewhere they are `WV3005`. Unit semantics (canvas-relative `vw`/`vh`/`svh`) are defined in
  design.md §11.
- **L-16** Durations are normalised to integer milliseconds (`0.25s` → `250`); a duration that is not an integer
  number of ms after normalisation is `WV1006`. Angles are normalised to degrees.
- **L-17** The `int` literal `0` (exactly) is also assignable to `length` (`0px`), `duration` (`0ms`) and `angle`
  (`0deg`) (§8.4).

#### 2.5.3 Colors

```
color_lit = "#" hex hex hex [ hex ] | "#" hex hex hex hex hex hex [ hex hex ] ;
hex       = digit | "A"…"F" | "a"…"f" ;
```

- **L-18** Accepted forms: `#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA` (case-insensitive), followed by a character that
  cannot continue an identifier. Any other length is `WV1007`. Colors are sRGB; alpha is last.
- **L-19** Colors are normalised to uppercase `#RRGGBBAA` (`#F0A` → `#FF00AAFF`, `#FF5A36` → `#FF5A36FF`).

#### 2.5.4 Strings

```
string_lit   = '"' { char | escape | interpolation } '"' ;
char         = any code point except '"', "\", "{", line terminators ;
escape       = "\" ( "n" | "t" | "r" | '"' | "\" | "{" | "}" | "u{" hex { hex } "}" ) ;
interpolation= "{" expr "}" ;
```

- **L-20** Strings are single-line: a line terminator before the closing quote is `WV1002`. Use `\n` for line breaks.
- **L-21** Escapes: `\n` LF, `\t` TAB, `\r` CR, `\"`, `\\`, `\{` and `\}` literal braces, `\u{X…}` with 1–6 hex
  digits naming a Unicode scalar value (not a surrogate, ≤ U+10FFFF). Anything else after `\` is `WV1004`; a bad
  `\u{…}` is `WV1005`.
- **L-22** `{` starts an interpolation containing one expression and ending at the matching `}` (brace depth is
  tracked; string literals nested inside the expression are allowed up to a nesting depth of 4). An empty
  interpolation `{}` is `WV2019`; an unterminated one is `WV1010`. A lone `}` outside an interpolation is a literal
  character (the formatter rewrites it as `\}`).
- **L-23** Interpolated values are converted with `str()` (§10.2); the expression type MUST be *printable*
  (`WV3038`): `bool`, `int`, `float`, `string`, `url`, `color`, `length`, `duration`, `angle`, string-literal unions,
  or an optional of these (`none` prints as the empty string).
- **L-24** A string literal with no interpolation is a *constant string*. The decoded UTF-8 size of a string literal
  MUST be ≤ 64 KiB (`WV5006`).

#### 2.5.5 Booleans and none

`true`, `false` (type `bool`); `none` (the only value of the `none` type, assignable only to optionals, §8.4).

### 2.6 Token references and ambient values

```
token_ref = "$" ident "." ident ;        (* $category.name, e.g. $color.primary *)
ambient   = "$event" | "$result" | "$viewer" | "$site" ;
```

- **L-25** `$` followed by `event`, `result`, `viewer` or `site` (not followed by `.` + identifier *as part of the
  same token*) is an ambient token; `$event.id` lexes as `$event` `.` `id`. Any other `$name` MUST be followed by
  `.` and an identifier and forms a `token_ref` whose first part MUST be one of the token categories
  `color space radius size font type shadow motion opacity z` (unknown category: design.md `WV4006`). Whitespace
  inside a token reference is not allowed. A lone `$` is `WV1009`.
- **L-26** Composite token members are accessed with ordinary postfix member access: `$type.h1.size`,
  `$shadow.card.0.color` (design.md D-3.6).

### 2.7 Operators and punctuation

```
( ) [ ] { } , : . ?. ? ?? = | ! + - * / % == != < <= > >= && ||
```

- **L-27** Tokenisation is maximal munch, with one exception: in **type contexts** (§3.8) the parser MUST split a `>=`
  token into `>` followed by `=` (so `const xs: list<int>= []` parses).

### 2.8 Line breaks (NEWLINE tokens)

Line breaks are significant only as separators. The lexer turns each run of line breaks (with any whitespace and
comments between them) into **at most one** `NL` token, according to this exact rule:

- **L-28** A run of line breaks between token *P* (previous) and token *N* (next) produces `NL` **iff**
  1. *P* is an **end token**: an identifier (including soft keywords), any literal, `token_ref`, `ambient`, `true`,
     `false`, `none`, `)`, `]`, `}` or `?`; **and**
  2. *N* is **not** a **continuation token**: `)` `]` `}` `,` `.` `?.` `?` `??` `||` `&&` `==` `!=` `<` `<=` `>` `>=`
     `+` `*` `/` `%` `|` `:` `=` `else`.
- **L-29** No `NL` is produced at the beginning or end of a file.

Consequences (normative): a line that ends with a binary operator, `,`, `(`, `[`, `{`, `:` or `=` continues on the
next line; a line that starts with `.`, `?`, `:` or a binary operator other than `-` continues the previous one;
`} else` may be split across lines. A line MUST NOT end with the ternary `?` intended as an operator (break before
`?` instead). Opening braces of blocks MUST be on the same line as the construct they open (a `{` on the next
line starts a new item).

### 2.9 Separators

```
SEP = "," | NL ;
```

- **L-30 Delimited lists** — argument lists, parameter lists, list and record literals, record types, import name
  lists, `site { }`, `state { }`, design category blocks: items are separated by **exactly one** `SEP`. A single
  trailing `SEP` before the closing delimiter is allowed. Two consecutive separators (`a,, b`) are `WV2001`.
- **L-31 Bodies** — the file top level and the bodies of `component`, `template`, `page`, `design`, `mode`,
  element children, `fill` blocks and statement blocks: items are separated by **zero or more** `SEP` tokens. Items
  may therefore be adjacent on one line (`Heading { name } slot intro`).

---

## 3. Grammar

### 3.1 Notation

EBNF (ISO 14977 style): `=` definition, `|` alternative, `[ x ]` optional, `{ x }` zero or more, `( )` grouping,
`"x"` terminal, `(* *)` comment. `SEP` and `NL` are as in §2.8–2.9. `IDENT` is `ident`; `Name` is an `ident` starting
with an uppercase letter; `key_name` is an `ident` **or any keyword** (used for member names, named-argument
keys, record keys and event names). `body_sep` = `{ SEP }`. `list_sep` = exactly one `SEP`.

### 3.2 Files

```
file          = header body_sep { import body_sep } { top_decl body_sep } ;
header        = "webster" version NL ;                (* version: the lexeme of a float_lit, see V-1 *)

import        = "import" "{" import_name { list_sep import_name } [ SEP ] "}" "from" string_lit
              | "import" "design" Name "from" string_lit
              | "import" "template" Name "from" string_lit ;
import_name   = IDENT [ "as" IDENT ] ;

top_decl      = site_decl | type_decl | const_decl | state_block | action_decl | page_decl
              | component_decl | fill_decl | design_decl | template_decl ;
```

- **G-1** The header MUST be the first token of the file (only comments, whitespace and blank lines may precede it):
  missing → `WV2002`, malformed (e.g. `webster 1`, `webster 1.0.0`) → `WV2003`. See §15 for version checks.
- **G-2** Imports MUST precede all declarations (`WV2008`). `import { … }` string literals MUST be constant strings.
- **G-3** Allowed top-level declarations per file kind (others are `WV2006`):

| Declaration | `.wview` | `.wcomp` | `.wdesign` | `.wtemplate` |
|---|---|---|---|---|
| `site` | exactly one (`WV2007` if repeated, `WV3007` if missing) | — | — | — |
| `type` | ✓ | ✓ | — | ✓ |
| `const` | ✓ | ✓ | — | — |
| `state` block | ✓ (at most one, `WV2007`) | — | — | — |
| `action` | ✓ | — | — | — |
| `page` | ✓ | — | — | — |
| `component` | ✓ (local to the file) | ✓ | — | ✓ (inside a template only) |
| `fill` | ✓ (only when the site uses a template) | — | — | — |
| `design` | — | — | ✓ (one or more) | — |
| `template` | — | — | — | ✓ (one or more) |

### 3.3 Declarations

```
site_decl     = "site" "{" [ site_member { list_sep site_member } [ SEP ] ] "}" ;
site_member   = key_name ":" expr ;

type_decl     = "type" Name "=" type_expr ;
const_decl    = "const" IDENT [ ":" type_expr ] "=" expr ;
state_block   = "state" "{" [ state_var { list_sep state_var } [ SEP ] ] "}" ;
state_var     = IDENT [ ":" type_expr ] "=" expr ;
action_decl   = "action" IDENT "(" [ params ] ")" block ;
params        = param { list_sep param } [ SEP ] ;
param         = IDENT ":" type_expr [ "=" expr ] ;

page_decl     = "page" IDENT [ string_lit ] [ "(" [ named_args ] ")" ] "{" page_body "}" ;
page_body     = body_sep { page_item body_sep } ;
page_item     = state_block | action_decl | child ;

component_decl= "component" Name [ "(" [ params ] ")" ] "{" comp_body "}" ;
comp_body     = body_sep { comp_item body_sep } ;
comp_item     = state_block | action_decl | event_decl | child ;
event_decl    = "event" IDENT "(" [ event_params ] ")" ;
event_params  = event_param { list_sep event_param } [ SEP ] ;
event_param   = IDENT ":" type_expr ;

fill_decl     = "fill" IDENT ( "{" children "}" | "=" expr ) ;

template_decl = "template" Name [ "(" [ params ] ")" ] "{" tmpl_body "}" ;
tmpl_body     = body_sep { tmpl_item body_sep } ;
tmpl_item     = slot_decl | site_decl | type_decl | const_decl | state_block | action_decl | page_decl | component_decl ;
slot_decl     = "slot" IDENT [ ":" type_expr [ "=" expr ] ] ;

design_decl   = "design" Name [ "extends" IDENT ] "{" design_body "}" ;
design_body   = body_sep { design_item body_sep } ;
design_item   = category_block | mode_block ;
mode_block    = "mode" IDENT "{" body_sep { category_block body_sep } "}" ;
category_block= category "{" [ token_def { list_sep token_def } [ SEP ] ] "}" ;
category      = "color" | "space" | "radius" | "size" | "font" | "type" | "shadow" | "motion" | "opacity" | "z" ;
token_def     = IDENT ":" expr ;
```

- **G-4** `page` title: the string literal after the id is the page title (constant string, ≤ 120 chars, `WV3042`); omitted → the id.
- **G-5** Page options are named arguments: `transition: auto | none | slide | fade | zoom` (default `auto`),
  `slug: "<slug>"` (default: the id lower-cased with `_` → `-`), `colorMode: auto | light | dark`, `hidden: bool` (a hidden page is
  outside the linear page order and reachable only by `navigate <id>` or deep link, viewport.md V-1.6).
  Unknown options are `WV3006`. Option values MUST be compile-time constants.
- **G-6** `extends` names an imported design or `base` (design.md D-4.6). `mode` names and design value
  semantics are owned by design.md §4; the grammar of `token_def` values is the expression grammar restricted to
  constants (design.md D-4.5).
- **G-7** In a template body, `slot x` is a **declaration**: without a type it declares an element slot; with a
  type it declares a data slot. Inside element children (§3.4), `slot` is an **outlet**.

### 3.4 Elements and children

```
children      = body_sep { child body_sep } ;
child         = element | if_child | for_child | slot_outlet | fill_block | text_child ;

element       = Name [ "(" [ named_args ] ")" ] [ "{" children "}" ] ;
if_child      = "if" expr "{" children "}" { "else" "if" expr "{" children "}" } [ "else" "{" children "}" ] ;
for_child     = "for" IDENT "in" expr [ "key" expr ] [ "index" IDENT ] "{" children "}" ;
slot_outlet   = "slot" [ IDENT ] [ "{" children "}" ] ;       (* braces: fallback content *)
fill_block    = "fill" IDENT "{" children "}" ;
text_child    = expr ;                                        (* MUST NOT start with an uppercase identifier, L-8 *)
```

- **G-8** An element without parentheses or braces (`Divider`, `slot`) is valid. Elements take **only named
  arguments** (`WV2013`).
- **G-9** `slot` without a name is the default outlet (`default`). An outlet with braces renders the braces'
  content when the slot is not filled.
- **G-10** `fill_block` is allowed only as a direct child of a user-component instance, or of a system component that
  declares slots (components.md), and names the slot to fill. All other children of a component instance fill its
  `default` slot.
- **G-11** In the `for` header, the expression after `in` ends where the next token cannot continue it; the soft
  keywords `key` and `index` therefore terminate it. `key` precedes `index` when both are present.

### 3.5 Arguments and handlers

```
named_args    = named_arg { list_sep named_arg } [ SEP ] ;
named_arg     = key_name ":" ( "bind" lvalue | expr )
              | "on" key_name ":" handler ;
handler       = statement | block ;
block         = "{" body_sep { statement body_sep } "}" ;

call_args     = expr { list_sep expr } [ SEP ]
              | key_name ":" expr { list_sep key_name ":" expr } [ SEP ] ;
```

- **G-12** A single-statement handler ends at the first `,` or `)` that is not nested inside it (statements contain no
  top-level commas). Use a block for several statements.
- **G-13** `bind` is allowed only as the value of a named argument (`WV2015`).
- **G-14** The same argument key MUST NOT appear twice (`WV3023`); `on x` and a prop `x` are different keys.
- **G-15** `call_args` are either all positional or all named (`WV2014`). Builtin calls (§10) take positional
  arguments only; template instantiations (§6.3) take named arguments only; actions and `emit` take either.

### 3.6 Statements

```
statement     = set_stmt | toggle_stmt | append_stmt | remove_stmt | navigate_stmt | open_stmt | share_stmt
              | copy_stmt | toast_stmt | emit_stmt | call_stmt | invoke_stmt | if_stmt ;
set_stmt      = "set" lvalue "=" expr ;
toggle_stmt   = "toggle" lvalue ;
append_stmt   = "append" expr "to" lvalue ;
remove_stmt   = "remove" ( "at" expr | expr ) "from" lvalue ;
navigate_stmt = "navigate" IDENT ;                                (* page id | next | prev | first | last *)
open_stmt     = "open" expr ;
share_stmt    = "share" ( "site" | "page" | "story" | "url" expr ) ;
copy_stmt     = "copy" expr ;
toast_stmt    = "toast" expr [ "tone" IDENT ] ;
emit_stmt     = "emit" IDENT "(" [ call_args ] ")" ;
call_stmt     = [ "call" ] IDENT "(" [ call_args ] ")" ;
invoke_stmt   = "invoke" action_path "(" [ named_args_expr ] ")" ;
action_path   = IDENT "." key_name { "." key_name } ;             (* e.g. webster.cart.add *)
named_args_expr = key_name ":" expr { list_sep key_name ":" expr } [ SEP ] ;
if_stmt       = "if" expr block { "else" "if" expr block } [ "else" block ] ;

lvalue        = IDENT { "." key_name | "[" expr "]" } ;
```

- **G-16** `to`, `from`, `at`, `tone` are recognised only in the positions shown. `remove at …` is the by-index form
  (a variable named `at` must be parenthesised: `remove (at) from xs`).
- **G-17** A statement starting with an identifier that is not a statement keyword MUST be a call statement
  (`IDENT "("`); anything else is `WV2001`.
- **G-18** `else` MUST follow the closing `}` of an `if` block (possibly on the next line, L-28); otherwise `WV2010`.

### 3.7 Expressions

```
expr          = ternary ;
ternary       = coalesce [ "?" expr ":" expr ] ;                  (* right-associative *)
coalesce      = or_expr { "??" or_expr } ;
or_expr       = and_expr { "||" and_expr } ;
and_expr      = eq_expr { "&&" eq_expr } ;
eq_expr       = rel_expr [ ( "==" | "!=" ) rel_expr ] ;           (* non-associative *)
rel_expr      = add_expr [ ( "<" | "<=" | ">" | ">=" ) add_expr ] ;  (* non-associative *)
add_expr      = mul_expr { ( "+" | "-" ) mul_expr } ;
mul_expr      = unary { ( "*" | "/" | "%" ) unary } ;
unary         = ( "!" | "-" ) unary | postfix ;
postfix       = primary { "." key_name | "." int_lit | "?." key_name | "[" expr "]" | "(" [ call_args ] ")" } ;
primary       = literal | IDENT | token_ref | ambient | "(" expr ")" | list_lit | record_lit ;
literal       = int_lit | float_lit | dimension_lit | duration_lit | angle_lit | color_lit | string_lit
              | "true" | "false" | "none" ;
list_lit      = "[" [ expr { list_sep expr } [ SEP ] ] "]" ;
record_lit    = "{" [ field_init { list_sep field_init } [ SEP ] ] "}" ;
field_init    = ( key_name | string_lit ) ":" expr ;
```

Precedence, lowest to highest:

| Level | Operators | Associativity | Notes |
|---|---|---|---|
| 1 | `c ? a : b` | right | `c` MUST be `bool` |
| 2 | `??` | left | left operand optional |
| 3 | `\|\|` | left | short-circuit, `bool` only |
| 4 | `&&` | left | short-circuit, `bool` only |
| 5 | `==` `!=` | none (`a == b == c` is `WV2009`) | structural equality |
| 6 | `<` `<=` `>` `>=` | none (`WV2009`) | |
| 7 | `+` `-` | left | |
| 8 | `*` `/` `%` | left | |
| 9 | unary `!` `-` | prefix | |
| 10 | `.` `.N` `?.` `[]` `()` | postfix, left | member, index, optional member, call |

- **G-19** `x.N` (integer member) is sugar for `x[N]`.
- **G-20** `(…)` call postfix applies only to a primary that names a builtin function (§10), a template (only as the
  value of `site.template`), or `asset`/`url`/`rgba`/`mix`/`alpha` in their allowed contexts. Calling anything else
  is `WV3012`. Actions are not callable in expressions (they are statements).
- **G-21** In `{ … }` *expression* position, `{` always starts a record literal (never a block).
- **G-22** Keys of a record literal are unique (`WV3023`). A string-literal key MUST be a constant string.

### 3.8 Types

```
type_expr     = union_type ;
union_type    = opt_type { "|" opt_type } ;
opt_type      = prim_type [ "?" ] ;
prim_type     = Name_or_ident [ "<" type_expr ">" ] | string_lit | record_type | "(" type_expr ")" ;
record_type   = "{" [ field_type { list_sep field_type } [ SEP ] ] "}" ;
field_type    = key_name ":" type_expr ;
```

`Name_or_ident` is a builtin type name (§8.1, lower-case except `Element`) or a type alias name. String literals in
types MUST be constant strings.

### 3.9 Ambiguity resolution summary (normative)

1. Soft keyword constructs win over expressions/names in their positions (L-10).
2. In child position an uppercase identifier starts an element (L-8).
3. In `{` expression position a record literal starts (G-21).
4. An expression ends at the first token that cannot continue it (soft keywords `key`, `index`, `to`, `from`,
   `tone`, an identifier, a `{`, a string literal).
5. Bare identifiers in an enum-typed argument position resolve per §9.5.

---

## 4. Modules and imports

- **M-1 Paths.** An import path is a constant string. Relative paths (`./`, `../`) are resolved against the
  importing file and MUST stay inside the project root (`WV3016`); the extension is REQUIRED. Absolute paths,
  URLs (`https:`, `data:` …) and backslashes are `WV3016`.
- **M-2 Packages.** Paths starting with `@webster/` name official libraries bundled with the compiler
  (`@webster/design/…` designs, `@webster/templates/…` templates, `@webster/ui/…` components). They are versioned
  with the compiler, never fetched from the network. Unknown package paths are `WV3016`. Third-party packages do
  not exist in 1.0. The official theme library is `@webster/design/themes/<name>` (`import design Sunset from
  "@webster/design/themes/sunset"`). The earlier path `@webster/themes/<name>` is a **deprecated alias** (V-6): it
  resolves to the same module and reports `WV6004` (warning, hint: the canonical path); it MAY be removed in 2.0
  (ADR-0800).
- **M-3 Kinds.** `import { … }` MUST target a `.wcomp` file (or a `@webster/ui/…` package) and may import components,
  type aliases and constants; `import design X` MUST target a `.wdesign` file and name a design declared there;
  `import template T` MUST target a `.wtemplate` file and name a template declared there. A kind mismatch is `WV3045`,
  a missing name `WV3017`.
- **M-4 Exports.** Every top-level declaration of a `.wcomp`, `.wdesign` or `.wtemplate` file is exported. Nothing in
  a `.wview` file is importable.
- **M-5 Cycles.** Import cycles are `WV3018` (message lists the cycle).
- **M-6 Aliases.** `import { Card as ProjectCard }` binds the local name `ProjectCard`. An imported or local
  component MUST NOT have the name of a system component (`WV3002`).
- **M-7 Uniqueness.** A name imported twice, or imported and declared, is `WV3002`.
- **M-8 Isolation.** A `.wcomp` file sees only its own declarations, its imports and builtins: it cannot reference a
  site's state, constants or pages.

---

## 5. Sites, pages and children

### 5.1 The `site` block

Members (all values MUST be compile-time constants, §9.7; unknown member `WV3006`; duplicates `WV3023`):

| Member | Type | Required | Notes |
|---|---|---|---|
| `title` | `string` | yes | 1–120 chars (`WV3042`); share/OG title; same limit as `sites.title` (data-model.md) |
| `description` | `string` | no | ≤ 500 chars (`WV3042`) |
| `kind` | `"profile" \| "story" \| "portfolio" \| "business" \| "page"` | no (default `page`, or the template's) | |
| `design` | design name | no | imported design or `base`; default the template's design, else `base` (design.md D-4.9) |
| `template` | template instantiation `T(name: value, …)` | no | §6.3 |
| `lang` | `string` | no (default `"ko-KR"`) | BCP 47; drives `format_number`/`format_date` |
| `visibility` | `"public" \| "unlisted" \| "followers" \| "friends" \| "private"` | no | author's request; the server policy is authoritative |
| `colorMode` | `"auto" \| "light" \| "dark"` | no (default `auto`) | design.md D-8.4 |
| `cover` | `image` | no | share card image, must be an asset |
| `tags` | `list<string>` | no | ≤ 10 tags, each 1–40 chars, lowercase, without whitespace, `#`, `,` or `/` (`WV3042`; Korean allowed) |
| `storyHours` | `int` | no | only for `kind: story` (`WV3006` otherwise); 1–168, default 24 |

### 5.2 Pages

- **S-1** Page ids are identifiers unique per site (`WV3002`), at most 64 characters long (`WV3050`; they are stored as the
  server's page key, data-model.md D-2.5) and MUST NOT be `next`, `prev`, `first`, `last` (`WV3030`).
  Slugs MUST match `[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?` and be unique (`WV3002`).
- **S-2** Page order is: template pages in template order (a site page with the same id **replaces** the template page
  in place), then the site's own new pages in source order.
- **S-3** A site MUST have at least one page (`WV4202` error variant: "site has no pages") and at most 50 (`WV5005`).
- **S-4** Page `state` is created when the page first renders and survives leaving and re-entering the page
  (runtime.md R-3.4). Page actions see page state.

### 5.3 Children

- **S-5 Text children** are expressions of printable type (L-23) rendered as text runs. Whether a component accepts
  text and which element children it accepts is defined by components.md (`WV3026`).
- **S-6 Elements** name a system component (components.md) or a user component in scope (`WV3003` otherwise).
- **S-7 `if` children** render the first branch whose condition is true. **`for` children** iterate a `list<T>`
  (`WV3005` for other types), binding the element to the loop variable and, with `index i`, the 0-based position to
  `i: int`. Both bindings are read-only.
- **S-8 Keys.** `key expr` gives each iteration a stable identity (runtime.md §4.2). The key expression MUST have a
  printable type. A `for` over a list of records without `key` is `WV4402` (warning). Statically duplicated keys in
  a list literal are `WV4403`.

---

## 6. Components and templates

### 6.1 Components

```wcomp
webster 1.0

type Project = { id: string, title: string, year: int, cover: image, link: url? }

component ProjectCard(project: Project, compact: bool = false) {
  state { hover: bool = false }
  event select(id: string)
  action pick() { emit select(project.id) }

  Card(padding: $space.md, radius: $radius.md, on tap: pick()) {
    Image(src: project.cover, alt: project.title)
    Heading(level: 3) { project.title }
    if !compact { Text(variant: caption) { "{project.year}" } }
    slot
  }
}
```

- **C-1 Parameters** (props) are read-only inside the component. A parameter without default whose type is not
  optional is required at every use (`WV3007`). Defaults MUST be compile-time constants.
- **C-2 State** is per instance; identity per runtime.md §4.2. State initialisers may read parameters, constants and
  earlier state of the same component.
- **C-3 Events.** `event name(p: T, …)` declares a custom event. `emit name(args)` (inside the component only)
  raises it; the user's handler sees `$event: { p: T, … }`. Emitting an undeclared event is `WV3049`.
- **C-4 Slots.** Outlets (`slot`, `slot name`) in the body declare the component's slots. The default slot receives
  the instance's non-`fill` children; `fill name { … }` fills named slots; filling an unknown slot is `WV3025`.
  Slot content is evaluated in the **caller's** scope.
- **C-5 Usage.** `ProjectCard(project: p, on select: set current = $event.id) { … }`. Unknown props `WV3006`, unknown
  events `WV3011`, type mismatches `WV3005`.
- **C-6 Recursion.** A component MUST NOT use itself directly or indirectly (`WV3027`).
- **C-7** A component body may contain several root elements; they are rendered in order at the use site.

### 6.2 Templates

```wtemplate
webster 1.0

type Project = { title: string, year: int, cover: image }

template Portfolio(name: string, role: string, accent: color = #FF5A36) {
  site { kind: portfolio }
  slot intro                        // element slot
  slot projects: list<Project> = [] // data slot
  page home "Home" {
    Section(fill: viewport) { Heading(level: 1) { name } Text { role } slot intro }
  }
  page work "Work" {
    for p in projects key p.title { Image(src: p.cover, alt: p.title) }
  }
}
```

### 6.3 Using a template

```wview
webster 1.0
import template Portfolio from "./portfolio.wtemplate"

site { title: "Jane", template: Portfolio(name: "Jane", role: "Designer") }
fill intro { Text { "Hi" } }
fill projects = [ { title: "Wave", year: 2025, cover: asset("wave.jpg") } ]
page about "About" { Section { Text { "More about me" } } }
```

- **T-1 Expansion.** Templates are expanded **at compile time**; WIR contains no template constructs (only
  `site.template` provenance). Template parameters become constants and data slots become constants (both in the
  template's own scope); element slots are replaced by their fill content (or their fallback).
- **T-2 Arguments.** Template instantiation takes named arguments only; required parameters missing are `WV3035`;
  values MUST be compile-time constants.
- **T-3 Fills.** `fill x { … }` fills an element slot, `fill x = expr` a data slot (type-checked against the slot
  type). A fill for an unknown slot or of the wrong kind is `WV3036`; a duplicate fill is `WV3036`. An unfilled element
  slot renders nothing; an unfilled data slot without default is `WV3035`.
- **T-4 Scopes.** Template pages see template params, data slots, template consts/state/actions; they do not see the
  site's declarations. Site pages do not see template declarations. Fill content is evaluated in the site's scope.
- **T-5 Site defaults.** A `site { }` block inside a template provides defaults for members the site does not set.
- **T-6 Overrides.** A site page with the id of a template page replaces it (S-2); this is reported as `WV4404` (info).

---

## 7. Statements and handlers

### 7.1 Handlers

`on <event>: <statement | block | actionName(args)>`. The handler runs when the component raises the event; `$event`
has the event's payload type (components.md for system components, the event declaration for user components) or
`none` when the event has no payload.

### 7.2 Assignable locations

`set`, `toggle`, `append`, `remove` and `bind` targets (lvalues) MUST denote site state, page state (inside that
page) or component state (inside that component), optionally followed by a field/index path (`WV3013` otherwise:
constants, parameters, loop variables and ambients are read-only).

### 7.3 Statement typing and semantics (runtime semantics: runtime.md §6)

| Statement | Typing | Meaning |
|---|---|---|
| `set p = e` | `e` assignable to type of `p` | write |
| `toggle p` | `p: bool` | `set p = !p` |
| `append e to p` | `p: list<T>`, `e: T` | add at end |
| `remove e from p` | `p: list<T>`, `e: T` | remove the first structurally equal element; absent → no-op |
| `remove at i from p` | `p: list<T>`, `i: int` | remove by index; negative counts from the end; out of range → no-op |
| `navigate x` | `x` page id or `next/prev/first/last` (`WV3014`) | paging within the site (never leaves it) |
| `open e` | `e: url` (string literals allowed, §8.4) | open with safety interstitial for non-WEBSTER URLs; §12.3 |
| `share site\|page\|story` / `share url e` | `e: url`, `https` only | share sheet |
| `copy e` | `e` printable | clipboard (plain text) |
| `toast e [tone t]` | `e` printable; `t ∈ neutral info success warning danger` | host toast |
| `emit ev(args)` | args match the event params | custom event to the parent (§6.1) |
| `[call] act(args)` | args match the action params | run a user action inline |
| `invoke webster.x(args)` | §7.4 | platform action; awaits; sets `$result` |
| `if/else` | conditions `bool` | conditional |

`share story` is valid only in `kind: story` sites (`WV3005`); `navigate x` to the current page is `WV4205` (info).

### 7.4 Platform actions

`invoke` names one of the 17 platform actions (shared contract; `PLATFORM_ACTIONS` in `packages/wir/src/host.ts`;
others are `WV3031`). Arguments are named; their Webster View types (derived from `PlatformActionArgs`) are:

| Action | Arguments (`?` = optional) | `$result.data` type |
|---|---|---|
| `webster.follow` / `webster.unfollow` | `userId: string?` | `{ following: bool }` |
| `webster.friend.request` | `userId: string?, message: string?` | `{ status: "pending" \| "friends" }` |
| `webster.react` | `kind: "like" \| "love" \| "wow" \| "fire" \| "clap", target: "site" \| "page"?` | `{ kind: string, active: bool }` |
| `webster.bookmark` | `target: "site" \| "page"?, value: bool?` | `{ bookmarked: bool }` |
| `webster.collection.add` | `collectionId: string?, target: "site" \| "page"?` | `{ collectionId: string }` |
| `webster.comment.open` | `target: "site" \| "page"?, commentId: string?` | `none` |
| `webster.guestbook.open` | — | `none` |
| `webster.guestbook.sign` | `message: string, private: bool?` | `{ entryId: string }` |
| `webster.dm.open` | `userId: string?, draft: string?` | `none` |
| `webster.form.submit` | `formId: string, fields: map<string>` | `{ accepted: bool }` |
| `webster.cart.add` | `productId: string, quantity: int?, variantId: string?` | `{ quantity: int, itemCount: int }` |
| `webster.checkout` | — | `{ status: "completed" \| "pending" }` |
| `webster.booking.request` | `serviceId: string, slot: string?, note: string?` | `{ status: string }` |
| `webster.site.open` | `siteId: string, pageId: string?` | `none` |
| `webster.profile.open` | `userId: string?, handle: string?` | `none` |
| `webster.story.open` | `storyId: string?, userId: string?` | `none` |

- **P-1** Unknown or missing required arguments are `WV3032`. Constant id arguments MUST match the id format
  (`prd_` + 26-char ULID etc.; `WV3032`). Value limits (lengths, quantity 1..99) are checked for constants at compile time
  and always at runtime (runtime.md §7.3).
- **P-2** After an `invoke`, the following statements of the same handler run see
  `$result: { ok: bool, data: D?, code: string?, message: string? }` where `D` is the data type of the **textually
  nearest preceding** `invoke` in the same or an enclosing statement list. Using `$result` with no preceding `invoke`
  is `WV3044`.
- **P-3** `invoke` inside `appear`/`disappear` handlers (or actions only reachable from them) is `WV4308`: platform
  actions require a user gesture (runtime.md R-6.7).
- **P-4** `webster.cart.add`, `webster.checkout` and `webster.booking.request` in a site whose `kind` is not
  `business` produce `WV4310` (warning).
- **P-5 Forms.** A form is declared by a `Form` element; its `id` argument MUST be a constant string matching
  `[a-zA-Z][a-zA-Z0-9_-]{0,63}` (`WV3034` when not constant, `WV3042` when malformed). Several `Form` elements MAY share an id
  (for example a form inside a reused component). A constant `formId` passed to `webster.form.submit` MUST name a form declared
  somewhere in the project (`WV3032`). The compiler records the declared ids in the bundle manifest `forms` (wir.md §9.2),
  which the server uses to accept submissions (runtime.md R-7.7).

---

## 8. Type system

### 8.1 Types

| Type | Values | Literal / constructor |
|---|---|---|
| `bool` | `true`, `false` | |
| `int` | integers −(2^53−1)…2^53−1 | `42` |
| `float` | IEEE-754 binary64, finite | `1.5`, `2e3` |
| `string` | Unicode text | `"…"` |
| `color` | sRGB + alpha | `#FF5A36`, `rgba(…)`, `mix(…)`, `$color.*` |
| `length` | number + unit | `16px`, `50%`, `100svh`, `$space.*` |
| `duration` | integer ms | `120ms`, `0.3s`, `$motion.*` |
| `angle` | degrees | `45deg` |
| `url` | absolute URL with allowed scheme | string literal (§8.4), `url(s)` |
| `image`, `video`, `audio` | uploaded media assets | `asset("x.jpg")` |
| `asset` | any uploaded asset (supertype of image/video/audio) | `asset("x.pdf")` |
| `shadow` | resolved shadow | `$shadow.*` only |
| `textstyle` | resolved typography | `$type.*` only |
| `Element` | element content | slots only (C-4); MUST NOT be used as a param/state/const type (`WV3037`) |
| `list<T>` | immutable ordered list | `[a, b]` |
| `map<T>` | string-keyed map | record literal |
| `{ a: T, b: U? }` | record (structural) | `{ a: 1, b: none }` |
| `T?` | `T` or `none` | |
| `"a" \| "b"` | string-literal union (enum) | `"a"` or bare `a` (§9.5) |
| `none` | the type of `none` | `none` |

- **Y-1 Aliases.** `type Name = T` introduces a structural alias (no nominal typing). Aliases MUST NOT be recursive
  directly or indirectly (`WV3028`).
- **Y-2 Unions.** A union MUST consist of string-literal members and **at most one** non-literal member
  (`length | "auto" | "fill"`). Other unions are `WV3005`. `T??` is `T?`.
- **Y-3 Record fields** are optional iff their type is optional; a record literal MAY omit optional fields (they are
  `none`) and MUST provide all others (`WV3022`). Unknown fields in a literal checked against a record type are
  `WV3021`.

### 8.2 Literal typing and inference

- **Y-4** Literal types: `42` → `int`; `1.5` → `float`; `"x"` → `string` (and the literal type `"x"` when checked
  against a union); `#F00` → `color`; `16px` → `length`; `120ms` → `duration`; `45deg` → `angle`; `none` → `none`;
  `[…]` → `list<T>` with `T` the least upper bound of the items (§8.4); `{…}` → the record type of its fields.
- **Y-5** `const` and state declarations MAY omit the type when the initialiser determines it. An initialiser whose
  type is `none`, `[]` or contains `none` items without another item type requires an annotation (`WV3019`).
- **Y-6** Least upper bound: identical types; `int ⊔ float = float`; `T ⊔ none = T?`; records with the same field
  names unify field-wise; anything else is `WV3005`.

### 8.3 Token types

| `$category.*` | Type |
|---|---|
| `color` | `color` |
| `space`, `radius`, `size` | `length` |
| `font` | `string` (family stack, usable where a font family is expected) |
| `type` | `textstyle` (members: `family: string`, `size: length`, `weight: int`, `line: float`, `tracking: length`, `italic: bool`) |
| `shadow` | `shadow` (members by index `.0`, layer fields `x y blur spread: length`, `color: color`) |
| `motion` | `duration` (or easing string for easing tokens) |
| `opacity` | `float` |
| `z` | `int` |

Unknown tokens are design.md `WV4001`; a token whose type does not fit is `WV4002`. Token references stay symbolic in
WIR (design.md D-3.8) and are resolved by the runtime against the active mode.

### 8.4 Assignability (`S` assignable to `T`)

1. `S` = `T`.
2. `int` → `float` (widening). No other numeric conversion; `float` → `int` needs `round/floor/ceil`.
3. `none` → `T?`; `S` → `T?` if `S` → `T`; `S?` → `T?` if `S` → `T`. `S?` → `T` is `WV3020`.
4. `image`, `video`, `audio` → `asset`.
5. String literal `"x"` → a union containing `"x"`, and → `string`. A non-literal `string` is not assignable to a
   literal union (`WV3005`).
6. `S` → a union `U` if `S` is assignable to some member of `U`.
7. A **constant string** is assignable to `url` if it is an absolute URL with an allowed scheme (§12.3) — otherwise
   `WV4301`/`WV4302`. A non-constant `string` requires `url(s)`.
8. The literal `0` → `length`, `duration`, `angle` (L-17).
9. `list<S>` → `list<T>` and `map<S>` → `map<T>` if `S` → `T` (values are immutable, so covariance is sound).
10. Record `S` → record `T` if every non-optional field of `T` exists in `S` with an assignable type, and every optional
    field of `T` present in `S` is assignable (width subtyping; extra fields are allowed and preserved).
11. A record whose field types are all assignable to `V` → `map<V>`.

### 8.5 Operators

| Operator | Operand types | Result |
|---|---|---|
| `+` | `int,int` → `int`; `float/int` mixed → `float`; `string,string` → `string`; `length,length` (same unit at runtime) → `length`; `duration,duration` → `duration`; `angle,angle` → `angle` | |
| `-` | as `+` except strings | |
| `*` | numbers as `+`; `length,float`/`float,length` → `length`; `duration,float` → `duration` | |
| `/` | `int,int` → `float`; floats → `float`; `length,float` → `length`; `duration,float` → `duration` | division by 0: runtime error |
| `%` | `int,int` → `int` (sign of dividend); floats → `float` | by 0: runtime error |
| unary `-` | `int`, `float`, `length`, `duration`, `angle` | same |
| `!` | `bool` | `bool` |
| `&&` `\|\|` | `bool` | `bool` (no truthiness) |
| `==` `!=` | any two types with a common supertype | `bool`; structural; `int`/`float` compare numerically; `none == none` |
| `<` … `>=` | numbers; `string` (code point order); `length` (same unit); `duration`; `angle` | `bool` |
| `??` | `T?`, `T` → `T` (`T?`, `T?` → `T?`) | |
| `?.` | `R?` record → field type made optional | |
| `[i]` | `list<T>[int]` → `T` (out of range: runtime error); `map<T>[string]` → `T?`; `string[int]` → `string` (one code point) | |

Any other combination is `WV3039`. `int` arithmetic overflowing ±(2^53−1) is a runtime error.

### 8.6 Component props

Prop types of system components are declared in `packages/components` (Webster View type syntax). The compiler MUST
check each argument with the rules above (reference implementation: `checkProps`, `checkEvents`, `checkChildren` of
`@webster/components`), report `WV3003/3005/3006/3007/3008/3011/3025/3026/3033/3042`, and the accessibility rules
declared there (§12.1).

---

## 9. Names and scoping

### 9.1 Namespaces

Separate namespaces: **values** (consts, state, params, actions-as-call-targets, loop vars, template params/data
slots), **types**, **components**, **pages**, **events** (per component), **slots** (per component/template), **tokens**
(`$cat.name`), **designs/templates** (import names). A name may exist in several namespaces.

### 9.2 Scope chain (innermost first)

| Context | Visible value names |
|---|---|
| site page body / page actions | loop vars & action params → page state → site state → site consts → builtins |
| site actions | action params → site state → site consts → builtins |
| site state initialisers | site consts → earlier site state |
| component body / actions | loop vars & action params → component state → component params → module consts → builtins |
| template page body | loop vars & params → page state → template state → template params & data slots → template consts → builtins |
| fill content / slot content | the scope of the place where it is written (caller) |
| `.wdesign` values | tokens only (design.md D-4.5) |

### 9.3 Shadowing

- **N-1** Declaring a name that already exists in the **same** scope is `WV3002`. A loop variable or action parameter MAY
  shadow outer names; this is `WV3029` (warning) when it shadows state or a const.
- **N-2** Builtin function names (§10) cannot be redeclared as values (`WV3030`).

### 9.4 Ambient values

| Name | Type | Available in |
|---|---|---|
| `$event` | payload of the handled event | handlers (and statements nested in them), not in actions (`WV3024`) |
| `$result` | §7.4 P-2 | statements after an `invoke` (`WV3044`) |
| `$viewer` | `{ signedIn: bool, isOwner: bool, following: bool, followedBy: bool, friends: bool, locale: string, colorScheme: "light" \| "dark", reducedMotion: bool }` | everywhere except constants (`WV3034`) |
| `$site` | `{ kind: "profile" \| "story" \| "portfolio" \| "business" \| "page", mode: "feed" \| "standalone" \| "preview" \| "embed", pageIndex: int, pageCount: int }` | everywhere except constants |

`$viewer` intentionally exposes no identity (runtime.md R-5.4).

### 9.5 Enum resolution (bare identifiers)

- **N-3** When an argument, field or `==`/`!=` operand is checked against a type `U` containing string-literal members,
  a bare identifier `x` that equals a member of `U` is the enum literal `"x"`, **even if** a value named `x` is in
  scope (then `WV3029`, warning: "`x` is an enum member here; write `(x)` to use the variable").
- **N-4** A bare identifier that is neither a member nor a visible value is `WV3008` when `U` has literal members, else
  `WV3001`.
- **N-5** Enum literals compile to WIR `{k:"lit", t:"enum"}` (wir.md §5).

### 9.6 Reserved names

Action names MUST NOT be statement keywords (`set toggle append remove navigate open share copy toast emit call invoke`)
(`WV3030`). Page ids MUST NOT be `next prev first last`. State, const and param names MUST NOT start with `$` (lexically
impossible) or be hard keywords.

### 9.7 Compile-time constants

A **constant expression** consists of literals, constants, template params, data slots, token refs, `asset(…)`,
and calls of pure builtins other than `now`, `today` and `format_date(…, "relative")` with constant arguments. Site
members, page options, defaults of params and constants MUST be constant (`WV3034`). Constants MUST NOT form cycles
(`WV3028`). The compiler MAY fold constant expressions; the result MUST equal runtime evaluation.

---

## 10. Builtin functions

### 10.1 Signatures

`N` ∈ {`int`, `float`} (mixed arguments widen to `float`), `T` any type, `R` a record type, `P` ∈ {`int`, `float`,
`string`}. Arguments marked *lit* MUST be constant strings naming a field of `R` (`WV3046`; unknown field `WV3047`).
Wrong arity or argument types are `WV3012`/`WV3005`. All builtins are pure and total except where a runtime error is
stated (then §11.5 applies).

| Builtin | Signature(s) | Semantics |
|---|---|---|
| `len` | `(string) -> int`, `(list<T>) -> int`, `(map<T>) -> int` | code points / elements / entries |
| `upper` | `(string) -> string` | Unicode default uppercase, locale-independent |
| `lower` | `(string) -> string` | Unicode default lowercase, locale-independent |
| `trim` | `(string) -> string` | strip leading/trailing White_Space |
| `concat` | `(string, string, …) -> string`, `(list<T>, list<T>, …) -> list<T>` | 2–16 args |
| `join` | `(list<string>, sep: string = "") -> string` | |
| `split` | `(string, sep: string) -> list<string>` | empty `sep` splits into code points |
| `contains` | `(string, string) -> bool`, `(list<T>, T) -> bool`, `(map<T>, string) -> bool` | substring / structural element / key |
| `starts_with` | `(string, string) -> bool` | |
| `ends_with` | `(string, string) -> bool` | |
| `replace` | `(s: string, find: string, with: string) -> string` | all non-overlapping occurrences; empty `find` returns `s` |
| `slice` | `(string, start: int, end: int? = none) -> string`, `(list<T>, int, int?) -> list<T>` | half-open; negative indices from the end; clamped |
| `reverse` | `(string) -> string`, `(list<T>) -> list<T>` | |
| `min` / `max` | `(N, N, …) -> N` (1–16 args), `(list<N>) -> N?` | empty list → `none` |
| `abs` | `(N) -> N` | |
| `round` | `(float) -> int`, `(float, digits: int) -> float` | half away from zero |
| `floor` / `ceil` | `(float) -> int` | |
| `clamp` | `(x: N, lo: N, hi: N) -> N` | `min(max(x, lo), hi)` |
| `format_number` | `(x: float, style: "decimal" \| "compact" \| "percent" \| "currency" = "decimal", currency: string = "KRW") -> string` | §10.3 |
| `format_date` | `(t: int \| string, style: "date" \| "time" \| "datetime" \| "month_day" \| "relative" \| "iso" = "date") -> string` | §10.3 |
| `now` | `() -> int` | epoch ms, sampled once per render pass / handler segment |
| `today` | `() -> string` | viewer-local `YYYY-MM-DD`, same sampling |
| `asset` | `(path: string) -> image \| video \| audio \| asset` | compile-time only; constant path; type by extension (§12.3) |
| `url` | `(string) -> url` | validates (§12.3); invalid → runtime error |
| `rgba` | `(r: int, g: int, b: int, a: float = 1.0) -> color` | channels clamped 0–255, alpha 0–1 |
| `mix` | `(a: color, b: color, t: float) -> color` | design.md §3.3 formula; `t` clamped |
| `if_none` | `(T?, T) -> T` | `x ?? y` |
| `is_none` | `(T?) -> bool` | |
| `range` | `(end: int) -> list<int>`, `(start: int, end: int, step: int = 1) -> list<int>` | half-open; `step` 0 → runtime error; ≤ 10 000 items |
| `keys` | `(map<T>) -> list<string>` | sorted by UTF-16 code units |
| `values` | `(map<T>) -> list<T>` | in key order |
| `count` | `(list<bool>) -> int`, `(list<R>, field: lit, value: V) -> int` | |
| `sum` | `(list<N>) -> N`, `(list<R>, field: lit) -> N` | empty → 0 |
| `sort` | `(list<P>, order: "asc" \| "desc" = "asc") -> list<P>` | stable; strings by code points |
| `sort_by` | `(list<R>, field: lit, order: "asc" \| "desc" = "asc") -> list<R>` | stable; `none` sorts last |
| `filter_by` | `(list<R>, field: lit, value: V) -> list<R>` | structural equality |
| `first` / `last` | `(list<T>) -> T?` | |
| `str` | `(Printable) -> string` | §10.2 |
| `to_int` | `(string \| float) -> int?` | decimal parse / truncation; failure → `none` |
| `to_float` | `(string \| int) -> float?` | decimal parse; failure → `none` |
| `px` | `(float) -> length` | |

`alpha(c, a)` and `transparent` exist only in `.wdesign` values (design.md §3.3).

### 10.2 `str()` (canonical text form)

`bool` → `true`/`false`; `int` → decimal without separators; `float` → ECMAScript `Number::toString` (shortest
round-trip) — integral floats print without fraction (`2.0` → `2`); `string` → itself; `url` → itself; `color` →
`#RRGGBB` when alpha is `FF`, else `#RRGGBBAA`; `length` → number + unit (`16px`, `50%`); `duration` → `<ms>ms`;
`angle` → `<n>deg`; enum literal → its text; `none` → `""`.

### 10.3 Locale formatting (deterministic)

Formatting uses the site's `lang` (not the viewer's), so every viewer sees the same text. Implementations MUST
produce exactly these outputs and MUST NOT depend on platform `Intl` data (runtime.md R-5.2). Supported language
subtags: `ko` and `en`; others fall back to `en` (later minor versions may add locales).

- `decimal`: grouping with `,` every 3 digits, `.` decimal point, up to 3 fraction digits with trailing zeros removed
  (`1234.5` → `1,234.5`).
- `compact`: `ko`: `만` (10^4), `억` (10^8), `조` (10^12) with up to 1 fraction digit, trailing `.0` removed
  (`12345` → `1.2만`); below 10^4 as `decimal`. `en`: `K` (10^3), `M` (10^6), `B` (10^9), `T` (10^12) (`1530` → `1.5K`).
- `percent`: `x × 100` with up to 1 fraction digit + `%` (`0.256` → `25.6%`).
- `currency`: `KRW` → `₩` + decimal with 0 fraction digits; `JPY` → `¥`, 0 digits; `USD` → `$`, `EUR` → `€`,
  `GBP` → `£` with exactly 2 fraction digits; other ISO codes → `CODE ` prefix with 2 digits. Rounding: half away from
  zero. Negative values prefix `-` before the symbol. (`x` is in major units here; components such as PriceTag take
  minor units.)
- `format_date` styles, with the viewer's time zone (the only viewer-dependent input; MUST be the device zone):
  `date`: `ko` `2025년 3월 7일`, `en` `Mar 7, 2025`; `time`: `ko` `오후 3:05`, `en` `3:05 PM`; `datetime`: date + `" "` + time;
  `month_day`: `ko` `3월 7일`, `en` `Mar 7`; `iso`: `YYYY-MM-DDTHH:mm:ssZ` in UTC; `relative` (clock-dependent): `ko`
  `방금`, `N분 전`, `N시간 전`, `N일 전` (< 7 days), else `date`; future: `N분 후`… ; `en`: `just now`, `N min ago`,
  `N h ago`, `N d ago`, else `date`. Thresholds: < 60 s "just now", < 60 min minutes, < 24 h hours, < 7 d days.
  Strings that are not ISO 8601 date-times are a runtime error.

---

## 11. Execution semantics (common to Web, iOS, Android)

The runtime (runtime.md) implements these rules; renderers only draw RenderNodes.

### 11.1 Instantiation order

1. Evaluate constants in dependency order (the compiler emits them topologically, wir.md §6).
2. Initialise site state in declaration order.
3. Select the design table (design.md §9).
4. Page and component state is initialised when its owner first renders (runtime.md R-3.4).

### 11.2 Evaluation

- **E-1** Expressions are pure. Evaluation order is left-to-right; `&&`, `||`, `??`, `?:` short-circuit. Arguments are
  evaluated before the call. Results never depend on evaluation order (no side effects), so implementations MAY
  memoise.
- **E-2** Rendering a page evaluates its body top-down into a RenderNode tree: `if` picks one branch, `for` expands
  each element of the list in list order, user components expand in place with their own state, slots are replaced
  by fills.

### 11.3 Reactivity

- **E-3** The view is a function of (constants, state, ambients, design table, clock sample). After each committed
  state change, every mounted page MUST be re-evaluated so that the rendered tree equals a fresh evaluation
  (dependency tracking is an optimisation, not a semantic). Changes within one handler segment are **batched** into a
  single commit (runtime.md R-6.1, R-6.5).
- **E-4** Two-way bindings: a component writes a bound value through the same commit mechanism as `set`, before
  running the component's `change` handler.

### 11.4 Handlers

- **E-5 Atomicity.** A handler runs to completion (or to an `invoke`) without interleaving; its writes commit
  atomically per segment; if any statement faults, the segment's writes and queued effects are discarded
  (runtime.md R-6.1–R-6.3).
- **E-6** Statements execute in order; each reads the state written by earlier statements of the same segment.
- **E-7** `call` and `emit` run synchronously in the same segment; the combined depth is limited (§13).

### 11.5 Runtime error policy

- **E-8** Runtime faults never crash the host. An expression fault (index out of range, division by zero, invalid
  `url()`, overflow, absent value on `.`, budget exceeded) makes the **innermost enclosing element** render its
  fallback: text children render as the empty string; a prop falls back to its default (or the component renders
  nothing if the prop is required); a `for` source falls back to `[]`; an `if` condition to `false`. A runtime
  diagnostic (`WR1xxx`) is reported with the WIR span.
- **E-9** A statement fault aborts the current handler segment (E-5) and reports `WR2xxx`.

### 11.6 Determinism

- **E-10** Given the same WIR, state, ambients, design table and clock sample, all platforms MUST produce the same
  RenderNode tree (types, keys, props, text) and the same state after a handler. In particular: integer and float
  semantics are IEEE-754 binary64 as in ECMAScript; string operations work on Unicode code points; sorting is stable;
  map iteration is by sorted key; formatting follows §10.3; there is no randomness source.
- **E-11** Renderers MAY vary only in what runtime.md §11.2 allows (font rasterisation, native control chrome,
  platform share/picker sheets, scroll physics within viewport.md bounds). They MUST NOT vary layout semantics of the
  props in components.md, text content, accessibility names/roles or event semantics.

### 11.7 Keyed identity

- **E-12** Identity of rendered nodes follows runtime.md §4.2: static position, `for` keys (`k:<canonical JSON of key>`),
  index-based identity without keys. State of a component instance lives as long as its identity; a changed key
  creates a new instance with fresh state.

---

## 12. Static semantic checks

### 12.1 Accessibility (normative minimum)

| Rule | Code | Severity |
|---|---|---|
| `Image`, `Video`, `Avatar` require `alt` unless `decorative: true` | WV4101 | error |
| Controls without an accessible name (`IconButton`, `Button` without `label`, `QRCode`, `Tab`, `Sheet`, `Progress`, `StoryRing`) | WV4102 | error |
| Empty `alt: ""` on non-decorative media | WV4103 | warning |
| Form inputs (`TextField`, `TextArea`, `Toggle`, `Checkbox`, `Select`, `Slider`) without `label` | WV4104 | error |
| `Video(autoplay: true)` without `muted: true` | WV4105 | error |
| Heading level skipped within a page (e.g. 1 → 3) | WV4106 | warning |
| More than one `Heading(level: 1)` on a page | WV4107 | warning |
| `tap` handler on a container (`Box`, `Card`, `ListItem`) without `label` and without text content | WV4108 | warning |
| Interactive element with a constant `width`/`height` below 44px | WV4109 | warning |
| Empty page title | WV4110 | warning |

Contrast, minimum text size and motion rules are owned by design.md §7/§12 (`WV40xx`).

### 12.2 Viewport

| Rule | Code | Severity |
|---|---|---|
| The first page SHOULD start with `Section(fill: viewport)` | WV4201 | warning |
| A page with no rendered content (empty body), or a site with no pages (error) | WV4202 | warning / error |
| Vertical `Scroll` (`axis: vertical`) nested in a page (fights page paging) | WV4203 | warning |
| Constant `px` `width` larger than 360px (the minimum canvas width, design.md D-10.3) | WV4204 | warning |
| `navigate` to the page it is on | WV4205 | info |
| `navigate next` on the last page / `prev` on the first page (statically known) | WV4206 | warning |
| `kind: story` site with more than 30 pages | WV4207 | warning |
| A page whose static node count exceeds 5 000 | WV4208 | warning |

### 12.3 Security

URL scheme allow-list: `http`, `https`, `mailto`, `tel`, `webster` (case-insensitive; WIR stores lowercase).

| Rule | Code | Severity |
|---|---|---|
| A constant URL (in `open`, `url()`, `share url`, `Link(href:)`, `SocialLinks`, any `url`-typed prop) with a scheme outside the allow-list, or no scheme | WV4301 | error |
| `javascript:`, `data:`, `file:`, `blob:`, `vbscript:` URLs anywhere (also inside strings passed to `url()`) | WV4302 | error |
| `asset("…")` path not declared/uploaded in the project, absolute, containing `..`, a scheme, or of an extension not allowed for the expected media type | WV4303 | error |
| An external URL where media is expected (`Image(src: "https://…")`) | WV4304 | error |
| `open` with a non-constant URL (checked at runtime against the same allow-list; runtime.md §7.5) | WV4305 | info |
| A `RichText` constant containing a link with a disallowed scheme | WV4306 | error |
| `share url` with a non-`https` constant URL | WV4307 | error |
| `invoke` reachable from `appear`/`disappear` | WV4308 | error |
| An input whose `name`/`label` suggests a credential ("password", "비밀번호", "PIN", "card number", "CVC") — the platform never collects credentials or payment details in sites | WV4309 | warning |
| Commerce actions outside `kind: business` | WV4310 | warning |

Asset extensions: images `jpg jpeg png webp avif gif`, video `mp4 webm mov`, audio `mp3 m4a aac ogg wav`, fonts
`woff2 woff otf ttf`, other assets `pdf vtt`. Asset paths are project-relative, `/`-separated, ≤ 512 bytes.

### 12.4 Other semantic rules

| Rule | Code | Severity |
|---|---|---|
| `if` condition is a constant | WV4401 | warning |
| `for` over records without `key` | WV4402 | warning |
| Statically duplicated keys | WV4403 | error |
| Site page overrides a template page | WV4404 | info |
| State declared but never read | WV4405 | info |
| Unused import | WV4406 | info |

---

## 13. Resource limits (normative)

The compiler MUST enforce these limits (constants: `COMPILER_LIMITS` and `WIR_LIMITS` in `@webster/wir/limits`).
Exceeding a limit is an error and stops code generation.

| Limit | Value | Code |
|---|---|---|
| Source size per file | 512 KiB (UTF-8 bytes) | WV5001 |
| Files per project (all kinds, including imports) | 200 | WV5002 |
| AST depth | 64 | WV5003 |
| AST nodes per project | 20 000 | WV5004 |
| Pages per site (after template expansion) | 50 | WV5005 |
| String literal (decoded UTF-8) | 64 KiB | WV5006 |
| Bundle size (`.wvb`, compressed) | 2 MiB | WV5007 |
| List literal items | 5 000 | WV5008 |
| Compile time (wall clock) | 10 s | WV5009 |
| WIR limits (wir.md §10: node depth 64, expression depth 64, 200 000 total nodes, 16 MiB uncompressed) | — | WV5010 |
| User components per project | 500 | WV5011 |
| Identifier length | 128 code points | WV5012 |
| Diagnostics per compilation (all files) | 1 000; the rest is summarised by one diagnostic | WV5013 |
| Static loop unrolling | none — loops are always executed at runtime | — |

Runtime limits (`RUNTIME_LIMITS`; runtime.md §4.4, R-5.6, §6.1): 10 000 statements per handler segment, call/emit
depth 32, lists 10 000 elements, strings 1 MiB, 100 000 evaluation steps per render pass, 20 000 RenderNodes per page.

---

## 14. Diagnostics

### 14.1 Format

Every diagnostic is a `Diagnostic` (`packages/wir/src/types.ts`):
`{ code, severity: "error" | "warning" | "info", message, file, range: { start: {line, col, offset}, end }, hint? }`.
Messages are English, use backticks for code, contain no source text longer than 80 characters, and never contain
secrets. The compiler MUST report all errors it can recover from, up to 1 000 diagnostics per compilation; further
ones are summarised by a single `WV5013` that is an error when at least one dropped diagnostic was an error and a
warning otherwise, so the outcome never changes (§13; A10 ADR-0834). It SHOULD continue after syntax errors by skipping
to the next `SEP` or closing delimiter, and MUST sort diagnostics by file, then offset. Codes are stable: a code's
meaning MUST NOT change within major version 1.

### 14.2 Registry

Ranges: `WV1xxx` lexical, `WV2xxx` syntax, `WV3xxx` names/types, `WV40xx` design (owned by design.md §15),
`WV41xx` accessibility, `WV42xx` viewport, `WV43xx` security, `WV44xx` other semantic, `WV5xxx` limits, `WV6xxx`
version. `{x}` marks message parameters.

| Code | Severity | Message template |
|---|---|---|
| WV1001 | error | invalid character `{char}` |
| WV1002 | error | unterminated string literal |
| WV1003 | error | unterminated block comment |
| WV1004 | error | invalid escape sequence `\{c}` |
| WV1005 | error | invalid Unicode escape `{text}` |
| WV1006 | error | malformed number `{text}` |
| WV1007 | error | invalid color literal `{text}`; expected 3, 4, 6 or 8 hex digits |
| WV1008 | error | unknown unit `{unit}`; expected px, %, vw, vh, svh, fr, em, ms, s or deg |
| WV1009 | error | malformed token reference `{text}`; expected `$category.name` |
| WV1010 | error | unterminated interpolation in string literal |
| WV1011 | error | source is not valid UTF-8 (byte offset {offset}) |
| WV1012 | error | forbidden whitespace or control character U+{hex} |
| WV1013 | error | bidirectional control character U+{hex} is not allowed |
| WV1014 | error | number `{text}` out of range |
| WV2001 | error | unexpected `{found}`; expected {expected} |
| WV2002 | error | missing header; files must start with `webster {major}.{minor}` |
| WV2003 | error | malformed header `{text}` |
| WV2004 | error | unclosed `{open}` opened at {line}:{col} |
| WV2005 | error | missing separator between {a} and {b} |
| WV2006 | error | `{decl}` is not allowed in a `{kind}` file / here |
| WV2007 | error | duplicate `{block}` block |
| WV2008 | error | imports must come before declarations |
| WV2009 | error | `{op}` cannot be chained; add parentheses |
| WV2010 | error | `else` without a preceding `if` block |
| WV2011 | error | invalid child; expected an element, `if`, `for`, `slot`, `fill` or a text expression |
| WV2012 | error | invalid assignment target |
| WV2013 | error | elements take named arguments only |
| WV2014 | error | do not mix positional and named arguments |
| WV2015 | error | `bind` is only allowed as a named argument value |
| WV2016 | error | duplicate `{clause}` clause in `for` |
| WV2017 | error | expected a statement or `{ … }` block after `on {event}:` |
| WV2018 | error | expected `:` after `on {event}` |
| WV2019 | error | empty interpolation `{}` |
| WV2020 | error | page options must be named arguments |
| WV3001 | error | unknown name `{name}` |
| WV3002 | error | `{name}` is already declared (or conflicts with system component `{name}`) |
| WV3003 | error | unknown component `{name}` |
| WV3004 | error | unknown type `{name}` |
| WV3005 | error | type mismatch: expected `{expected}`, found `{found}` |
| WV3006 | error | unknown property `{prop}` on `{target}` |
| WV3007 | error | missing required property `{prop}` on `{target}` |
| WV3008 | error | invalid value `{value}` for `{prop}`; expected one of {values} |
| WV3011 | error | unknown event `{event}` on `{target}` |
| WV3012 | error | `{fn}` expects {expected} argument(s), got {count} (or: `{fn}` is not callable) |
| WV3013 | error | cannot assign to `{name}`: only state can be assigned |
| WV3014 | error | unknown page `{id}` |
| WV3015 | error | unknown action `{name}` |
| WV3016 | error | cannot resolve import `{path}` |
| WV3017 | error | `{name}` is not declared in `{path}` |
| WV3018 | error | import cycle: {cycle} |
| WV3019 | error | cannot infer the type of `{name}`; add a type annotation |
| WV3020 | error | `{type}?` may be `none`; expected `{type}` (use `??` or `if_none`) |
| WV3021 | error | unknown field `{field}` on `{type}` |
| WV3022 | error | missing field `{field}` of `{type}` |
| WV3023 | error | duplicate key `{key}` |
| WV3024 | error | `$event` is not available here |
| WV3025 | error | unknown slot `{slot}` on `{target}` |
| WV3026 | error | `{child}` is not allowed as a child of `{target}` |
| WV3027 | error | component `{name}` uses itself: {cycle} |
| WV3028 | error | cyclic definition: {cycle} |
| WV3029 | warning | `{name}` shadows {what} |
| WV3030 | error | `{name}` is a reserved name |
| WV3031 | error | unknown platform action `{name}` |
| WV3032 | error | invalid argument `{arg}` for `{action}`: {reason} |
| WV3033 | error | invalid `bind`: {reason} |
| WV3034 | error | `{what}` must be a compile-time constant |
| WV3035 | error | template `{name}`: {reason} |
| WV3036 | error | invalid fill `{slot}`: {reason} |
| WV3037 | error | `Element` cannot be used as a {what} type |
| WV3038 | error | `{type}` cannot be converted to text |
| WV3039 | error | operator `{op}` is not defined for `{left}` and `{right}` |
| WV3040 | warning | `{name}` should be {convention} |
| WV3041 | info | `{name}` is declared but never used |
| WV3042 | error | value {value} out of range [{min}, {max}] for `{prop}` |
| WV3043 | warning | `{prop}` usually takes `${expected}.*` tokens, found `${found}.*` |
| WV3044 | error | `$result` used before any `invoke` |
| WV3045 | error | `{path}` is a `{kind}` file; cannot import {what} from it |
| WV3046 | error | argument {n} of `{fn}` must be a constant field name |
| WV3047 | error | `{field}` is not a field of `{type}` |
| WV3049 | error | `{name}` is not a declared event of `{component}` |
| WV3050 | error | page id `{id}` is longer than 64 characters |
| WV40xx | — | design diagnostics, see design.md §15 (e.g. WV4001 unknown token, WV4002 token type mismatch) |
| WV4101 | error | `{component}` requires `alt` unless `decorative: true` |
| WV4102 | error | `{component}` requires an accessible name (`{prop}`) |
| WV4103 | warning | empty `alt` on `{component}`; use `decorative: true` for decorative media |
| WV4104 | error | `{component}` requires `label` |
| WV4105 | error | autoplaying `Video` must set `muted: true` |
| WV4106 | warning | heading level jumps from {from} to {to} |
| WV4107 | warning | page `{page}` has more than one level-1 heading |
| WV4108 | warning | tappable `{component}` has no accessible name |
| WV4109 | warning | touch target {size} is smaller than 44px |
| WV4110 | warning | page `{page}` has an empty title |
| WV4201 | warning | the first page should start with `Section(fill: viewport)` |
| WV4202 | warning / error | page `{page}` has no content / site has no pages |
| WV4203 | warning | vertical `Scroll` inside a page conflicts with page paging |
| WV4204 | warning | width {width} exceeds the minimum canvas width (360px) |
| WV4205 | info | `navigate {page}` targets the current page |
| WV4206 | warning | `navigate {dir}` on the {first/last} page has no effect |
| WV4207 | warning | stories should have at most 30 pages |
| WV4208 | warning | page `{page}` renders more than 5 000 nodes |
| WV4301 | error | URL scheme `{scheme}` is not allowed; use http, https, mailto, tel or webster |
| WV4302 | error | `{scheme}:` URLs are forbidden |
| WV4303 | error | asset `{path}` is not part of the project ({reason}) |
| WV4304 | error | external URL used as media source; upload the file and use `asset("…")` |
| WV4305 | info | URL is checked at runtime |
| WV4306 | error | link with disallowed scheme in `RichText` |
| WV4307 | error | `share url` requires an https URL |
| WV4308 | error | `invoke` is not allowed in `{event}` handlers (requires a user gesture) |
| WV4309 | warning | sites must not collect credentials or payment details (`{text}`) |
| WV4310 | warning | `{action}` is meant for business sites |
| WV4401 | warning | condition is always {value} |
| WV4402 | warning | `for` without `key`; items are identified by position |
| WV4403 | error | duplicate key {key} |
| WV4404 | info | page `{id}` overrides the template page |
| WV4405 | info | state `{name}` is never read |
| WV4406 | info | unused import `{name}` |
| WV5001 | error | file is {size} bytes; the limit is 512 KiB |
| WV5002 | error | project has more than 200 files |
| WV5003 | error | nesting deeper than 64 |
| WV5004 | error | project has more than 20 000 syntax nodes |
| WV5005 | error | site has more than 50 pages |
| WV5006 | error | string literal larger than 64 KiB |
| WV5007 | error | bundle is {size} bytes; the limit is 2 MiB |
| WV5008 | error | list literal has more than 5 000 items |
| WV5009 | error | compilation exceeded 10 s |
| WV5010 | error | generated WIR exceeds {limit} |
| WV5011 | error | project has more than 500 components |
| WV5012 | error | identifier longer than 128 characters |
| WV5013 | error | too many diagnostics; {count} more not reported (a warning when no error was dropped) |
| WV6001 | error | language version {version} is not supported (supported major: {major}) |
| WV6002 | error | language version {version} is newer than this compiler ({supported}); update WEBSTER |
| WV6003 | info | project mixes language versions {versions}; compiling as {effective} |
| WV6004 | warning | `{feature}` is deprecated since {since} and will be removed in {removal} |
| WV6005 | error | `{feature}` requires `webster {version}` or later in the header |
| WV6006 | error | WIR version {version} is not supported |

Codes not listed are reserved. `WV3009`, `WV3010` and `WV3048` are intentionally unassigned (token errors use design.md
`WV4001/WV4002`).

---

## 15. Versioning and compatibility

- **V-1** The header `webster MAJOR.MINOR` declares the language version of the file; MAJOR and MINOR are the
  digit sequences of the header lexeme (`1.10` is minor 10). Leading zeros are `WV2003`.
- **V-2** A compiler supporting `X.Y` MUST accept files with major `X` and minor ≤ `Y`; major ≠ `X` is `WV6001`,
  minor > `Y` is `WV6002`.
- **V-3** Files of one project MAY declare different minor versions of the same major. Each file is checked against
  its own version (a feature introduced in a later minor than the file's header is `WV6005`); the project's effective
  version is the maximum (`WV6003`, info) and is written to WIR `lang`.
- **V-4** WIR carries `wir: "1.0"`. Decoders and runtimes MUST reject an unsupported WIR major (`WV6006`/`WR5002`) and
  MUST accept older minors of the same major. A WIR minor bump only **adds** optional fields, node/expression/
  statement kinds, builtins, components or props; it never changes the meaning of existing ones. A document that uses
  a WIR feature newer than the runtime is rejected by validation, so producers MUST emit the lowest WIR minor that
  can express the document.
- **V-5 Minor language versions** may add: keywords only as **soft** keywords, builtins, statements, system
  components/props/events, diagnostics (new codes), types. They MUST NOT change the meaning or validity of a program
  that was valid under an earlier minor, except to fix security issues (announced via ADR).
- **V-6 Deprecation.** A feature is deprecated in minor `N` (`WV6004` warning, with a formatter rewrite where possible)
  and MAY be removed only in the next major. Removal requires an ADR and a migration note.
- **V-7** The built-in `base` design is versioned with the language major (design.md §5); WIR `design.baseVersion`
  records it.

---

## 16. Canonical formatting (`wv fmt`)

The formatter output is the canonical form; it MUST be idempotent and MUST preserve the AST and comments.

- **F-1** 2-space indentation, no tabs; LF line endings; a single trailing newline; no trailing whitespace; UTF-8
  without BOM.
- **F-2** File layout: header, one blank line, imports (sorted: relative imports by path, then `@webster/` imports;
  `import design`/`import template` after `import { }`), one blank line, declarations. Exactly one blank line between
  top-level declarations; at most one blank line kept between items in bodies (user blank lines are preserved up to one).
- **F-3** Spaces: around binary operators, `=`, `?` and `:` of the ternary; after `:` in arguments, records and
  types (none before); after `,`; inside non-empty record braces `{ a: 1 }`; none inside `()` and `[]`; one space
  before `{` of blocks; `on tap: …`.
- **F-4** Argument lists, list literals and record literals are printed on one line if the whole line fits in
  **80 columns**; otherwise one item per line, indented one level, **with a trailing comma** after the last item,
  and the closing delimiter on its own line. Single-line forms never have a trailing comma.
- **F-5** Delimited blocks with members (`site { }`, `state { }`, design category blocks) are printed one member per
  line without commas when they have more than one member or do not fit; `state { a: int = 0 }` stays on one line
  when it has one member and fits.
- **F-6** Element children are printed one per line. An element whose children are a single text child is printed on
  one line if it fits (`Heading(level: 1) { "Jane Doe" }`). An element with no children has no braces; an element with
  no arguments and children has no parentheses (`Section { … }`); an element with neither is printed as `Name()` when
  it is a user component, else `Name`.
- **F-7** Statement blocks with one statement that fits are printed inline (`on tap: toggle liked`); otherwise as a
  block, one statement per line.
- **F-8** `else`/`else if` are printed on the same line as the closing `}`.
- **F-9** Literals are printed canonically: colors uppercase as written length (`#ff5a36` → `#FF5A36`); numbers as
  written without `_` changes; strings with the minimal escapes (`\"`, `\\`, `\n`, `\t`, `\{`, `\}`; control characters
  as `\u{…}`).
- **F-10** Comments stay attached to the following item (leading) or to the end of the line (trailing, preceded by
  two spaces).

---

## 17. Compilation to WIR (summary)

The mapping is normative in [wir.md](./wir.md). In short: one WIR document per project; templates expanded;
components emitted once each under a project-unique name (`<module>::<Name>` for imported modules, `Name` for the
entry file); constants in dependency order; enum literals as `{k:"lit",t:"enum"}`; token references symbolic;
`asset("…")` resolved to the asset table; `$event/$result/$viewer/$site` as dedicated expression kinds; builtin calls
by name; source spans optional. The compiler MUST validate its output with `validateWir` (with
`isSystemComponent` from `@webster/components`) and treat a failure as an internal error.

---

## Appendix A. The brief example (conformance fixture)

`main.wview` (identical to 00-brief.md §4):

```wview
webster 1.0

import { ProjectCard } from "./cards.wcomp"
import design Sunset from "./sunset.wdesign"

site {
  title: "Jane Doe — Product Designer"
  description: "Seoul-based designer"
  kind: portfolio
  design: Sunset
}

type Project = { title: string, year: int, cover: image, link: url? }

const projects: list<Project> = [
  { title: "Wave", year: 2025, cover: asset("wave.jpg"), link: none },
]

state {
  liked: bool = false
  filter: string = "all"
}

page home "Home" {
  Section(fill: viewport, background: $color.surface) {
    Stack(gap: $space.md, align: center, justify: center) {
      Avatar(src: asset("me.jpg"), size: xl, alt: "Jane")
      Heading(level: 1) { "Jane Doe" }
      Text(variant: lead) { "Designing calm software · {len(projects)} projects" }
      Row(gap: $space.sm) {
        FollowButton()
        ShareButton(target: site)
        Button(label: liked ? "Liked" : "Like", on tap: toggle liked)
      }
    }
  }
  Section {
    Grid(columns: 2, gap: $space.sm) {
      for p in projects key p.title {
        ProjectCard(project: p)
      }
    }
    if liked { Badge(tone: success) { "Thanks!" } }
  }
}
```

Notes: `FollowButton()` is a system component with empty argument list (formatter prints `FollowButton`);
`kind: portfolio`, `align: center`, `size: xl`, `variant: lead`, `target: site`, `tone: success`, `fill: viewport`
are enum literals (§9.5); `ProjectCard` takes `project: Project` structurally (§8.4 rule 10).

`cards.wcomp`:

```wcomp
webster 1.0

type Project = { title: string, year: int, cover: image, link: url? }

component ProjectCard(project: Project, compact: bool = false) {
  event select(title: string)

  Card(radius: $radius.md, shadow: $shadow.card, label: project.title, on tap: emit select(project.title)) {
    Image(src: project.cover, alt: project.title, ratio: 1.5)
    Heading(level: 3) { project.title }
    if !compact { Text(variant: caption) { "{project.year}" } }
    if project.link != none { Link(href: project.link ?? "https://webster.example") { "Open" } }
  }
}
```

`sunset.wdesign`: the Sunset design of design.md §4.1.

### Token stream of a fragment (informative)

`Button(label: liked ? "Liked" : "Like", on tap: toggle liked)` lexes as
`Name(Button) ( key(label) : IDENT(liked) ? STRING : STRING , on key(tap) : IDENT(toggle) IDENT(liked) )`;
`toggle` is a soft keyword in statement position (L-10), and the handler ends at `)` (G-12).

## Appendix B. Statement and handler examples (informative)

```wview
page shop "Shop" {
  state {
    count: int = 0
    visitor: string = ""
  }
  Stack(gap: $space.md) {
    for p in products key p.id {
      ProductCard(productId: p.id, title: p.name, image: p.image, price: p.price) {
        BuyButton(productId: p.id, label: "담기", on tap: {
          invoke webster.cart.add(productId: p.id, quantity: 1)
          if $result.ok {
            set count = $result.data?.itemCount ?? count
            toast "{p.name} 담았어요" tone success
          } else {
            toast $result.message ?? "실패했어요" tone danger
          }
        })
      }
    }
    Form(id: "contact", on submit: invoke webster.form.submit(formId: "contact", fields: $event.values)) {
      TextField(label: "이름", name: "name", value: bind visitor)
    }
  }
}
```
