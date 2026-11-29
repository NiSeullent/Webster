/**
 * Builtin function table (docs/spec/language.md §9). The signature strings are
 * informative mirrors of the spec; arity bounds are normative and used by the
 * WIR validator. `asset` is compile-time only and never appears in WIR.
 */
import type { BuiltinName } from './types.js';

export interface BuiltinInfo {
  minArgs: number;
  maxArgs: number;
  /** Overload signatures in Webster View type syntax. */
  signatures: string[];
  /** Indices of arguments that MUST be string literals at compile time (field names). */
  literalArgs?: number[];
  /** True when the result depends on the clock (now/today/format_date relative). */
  clock?: boolean;
  summary: string;
}

export const BUILTINS: Record<BuiltinName, BuiltinInfo> = {
  len: { minArgs: 1, maxArgs: 1, signatures: ['len(x: string) -> int', 'len(x: list<T>) -> int', 'len(x: map<T>) -> int'], summary: 'Length in Unicode code points (string) or element count.' },
  upper: { minArgs: 1, maxArgs: 1, signatures: ['upper(s: string) -> string'], summary: 'Locale-independent Unicode uppercase.' },
  lower: { minArgs: 1, maxArgs: 1, signatures: ['lower(s: string) -> string'], summary: 'Locale-independent Unicode lowercase.' },
  trim: { minArgs: 1, maxArgs: 1, signatures: ['trim(s: string) -> string'], summary: 'Remove leading/trailing Unicode White_Space.' },
  concat: { minArgs: 2, maxArgs: 16, signatures: ['concat(a: string, b: string, ...) -> string', 'concat(a: list<T>, b: list<T>, ...) -> list<T>'], summary: 'Concatenate strings or lists.' },
  join: { minArgs: 1, maxArgs: 2, signatures: ['join(xs: list<string>, sep: string = "") -> string'], summary: 'Join strings with a separator.' },
  split: { minArgs: 2, maxArgs: 2, signatures: ['split(s: string, sep: string) -> list<string>'], summary: 'Split on a non-empty separator (empty sep splits into code points).' },
  contains: { minArgs: 2, maxArgs: 2, signatures: ['contains(s: string, sub: string) -> bool', 'contains(xs: list<T>, x: T) -> bool', 'contains(m: map<T>, key: string) -> bool'], summary: 'Substring / element (deep equality) / key test.' },
  starts_with: { minArgs: 2, maxArgs: 2, signatures: ['starts_with(s: string, prefix: string) -> bool'], summary: 'Prefix test.' },
  ends_with: { minArgs: 2, maxArgs: 2, signatures: ['ends_with(s: string, suffix: string) -> bool'], summary: 'Suffix test.' },
  replace: { minArgs: 3, maxArgs: 3, signatures: ['replace(s: string, find: string, with: string) -> string'], summary: 'Replace all non-overlapping occurrences (find must be non-empty).' },
  slice: { minArgs: 2, maxArgs: 3, signatures: ['slice(s: string, start: int, end: int? = none) -> string', 'slice(xs: list<T>, start: int, end: int? = none) -> list<T>'], summary: 'Sub-range; negative indices count from the end; clamped, never fails.' },
  reverse: { minArgs: 1, maxArgs: 1, signatures: ['reverse(s: string) -> string', 'reverse(xs: list<T>) -> list<T>'], summary: 'Reverse code points / elements.' },
  min: { minArgs: 1, maxArgs: 16, signatures: ['min(a: N, b: N, ...) -> N', 'min(xs: list<N>) -> N?'], summary: 'Minimum; N is int or float (mixed widens to float).' },
  max: { minArgs: 1, maxArgs: 16, signatures: ['max(a: N, b: N, ...) -> N', 'max(xs: list<N>) -> N?'], summary: 'Maximum; N is int or float.' },
  abs: { minArgs: 1, maxArgs: 1, signatures: ['abs(x: N) -> N'], summary: 'Absolute value.' },
  round: { minArgs: 1, maxArgs: 2, signatures: ['round(x: float) -> int', 'round(x: float, digits: int) -> float'], summary: 'Round half away from zero.' },
  floor: { minArgs: 1, maxArgs: 1, signatures: ['floor(x: float) -> int'], summary: 'Largest integer <= x.' },
  ceil: { minArgs: 1, maxArgs: 1, signatures: ['ceil(x: float) -> int'], summary: 'Smallest integer >= x.' },
  clamp: { minArgs: 3, maxArgs: 3, signatures: ['clamp(x: N, lo: N, hi: N) -> N'], summary: 'min(max(x, lo), hi).' },
  format_number: { minArgs: 1, maxArgs: 3, signatures: ['format_number(x: float, style: "decimal" | "compact" | "percent" | "currency" = "decimal", currency: string = "KRW") -> string'], summary: 'Deterministic locale formatting per site lang (language.md §9.3).' },
  format_date: { minArgs: 1, maxArgs: 2, clock: true, signatures: ['format_date(t: int | string, style: "date" | "time" | "datetime" | "month_day" | "relative" | "iso" = "date") -> string'], summary: 'Format epoch-ms or ISO 8601 timestamp per site lang and viewer time zone.' },
  now: { minArgs: 0, maxArgs: 0, clock: true, signatures: ['now() -> int'], summary: 'Epoch milliseconds, frozen per evaluation batch.' },
  today: { minArgs: 0, maxArgs: 0, clock: true, signatures: ['today() -> string'], summary: 'Viewer-local date "YYYY-MM-DD", frozen per evaluation batch.' },
  url: { minArgs: 1, maxArgs: 1, signatures: ['url(s: string) -> url'], summary: 'Parse/validate an absolute URL with an allowed scheme; runtime error otherwise.' },
  rgba: { minArgs: 3, maxArgs: 4, signatures: ['rgba(r: int, g: int, b: int, a: float = 1.0) -> color'], summary: 'Construct a color; channels clamped to 0..255 and alpha to 0..1.' },
  mix: { minArgs: 3, maxArgs: 3, signatures: ['mix(a: color, b: color, t: float) -> color'], summary: 'Linear sRGB-channel interpolation, t clamped to 0..1.' },
  if_none: { minArgs: 2, maxArgs: 2, signatures: ['if_none(x: T?, fallback: T) -> T'], summary: 'Same as x ?? fallback.' },
  is_none: { minArgs: 1, maxArgs: 1, signatures: ['is_none(x: T?) -> bool'], summary: 'True when x is none.' },
  range: { minArgs: 1, maxArgs: 3, signatures: ['range(end: int) -> list<int>', 'range(start: int, end: int, step: int = 1) -> list<int>'], summary: 'Half-open integer range; step must be non-zero.' },
  keys: { minArgs: 1, maxArgs: 1, signatures: ['keys(m: map<T>) -> list<string>'], summary: 'Keys sorted by UTF-16 code units.' },
  values: { minArgs: 1, maxArgs: 1, signatures: ['values(m: map<T>) -> list<T>'], summary: 'Values in key order.' },
  count: { minArgs: 1, maxArgs: 3, literalArgs: [1], signatures: ['count(xs: list<bool>) -> int', 'count(xs: list<R>, field: string, value: V) -> int'], summary: 'Count true elements, or records whose field equals value.' },
  sum: { minArgs: 1, maxArgs: 2, literalArgs: [1], signatures: ['sum(xs: list<N>) -> N', 'sum(xs: list<R>, field: string) -> N'], summary: 'Sum of numbers or of a numeric record field.' },
  sort: { minArgs: 1, maxArgs: 2, signatures: ['sort(xs: list<P>, order: "asc" | "desc" = "asc") -> list<P>'], summary: 'Stable sort of int/float/string lists (strings by code points).' },
  sort_by: { minArgs: 2, maxArgs: 3, literalArgs: [1], signatures: ['sort_by(xs: list<R>, field: string, order: "asc" | "desc" = "asc") -> list<R>'], summary: 'Stable sort of records by a field; none sorts last.' },
  filter_by: { minArgs: 3, maxArgs: 3, literalArgs: [1], signatures: ['filter_by(xs: list<R>, field: string, value: V) -> list<R>'], summary: 'Records whose field deep-equals value.' },
  first: { minArgs: 1, maxArgs: 1, signatures: ['first(xs: list<T>) -> T?'], summary: 'First element or none.' },
  last: { minArgs: 1, maxArgs: 1, signatures: ['last(xs: list<T>) -> T?'], summary: 'Last element or none.' },
  str: { minArgs: 1, maxArgs: 1, signatures: ['str(x: Printable) -> string'], summary: 'Canonical text form (language.md §9.2).' },
  to_int: { minArgs: 1, maxArgs: 1, signatures: ['to_int(x: string | float) -> int?'], summary: 'Parse decimal integer or truncate float; none on failure.' },
  to_float: { minArgs: 1, maxArgs: 1, signatures: ['to_float(x: string | int) -> float?'], summary: 'Parse decimal number; none on failure.' },
  px: { minArgs: 1, maxArgs: 1, signatures: ['px(n: float) -> length'], summary: 'Number to a px length.' },
};
