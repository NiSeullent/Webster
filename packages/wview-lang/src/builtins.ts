/**
 * Static typing of builtin functions (language.md §10.1).
 */
import { BUILTINS, BUILTIN_NAMES, type BuiltinName } from '@webster/wir';
import {
  T_BOOL,
  T_COLOR,
  T_FLOAT,
  T_INT,
  T_LENGTH,
  T_STRING,
  T_UNKNOWN,
  T_URL,
  assignable,
  isNumeric,
  isOptional,
  isPrim,
  isPrintable,
  isUnknown,
  list,
  lit,
  lub,
  nonOpt,
  opt,
  strip,
  typeToString,
  union,
  type Type,
} from './types.js';

export const BUILTIN_SET: ReadonlySet<string> = new Set<string>([...BUILTIN_NAMES, 'asset']);

/** Builtins that are only available inside `.wdesign` values. */
export const DESIGN_ONLY_FUNCTIONS = new Set(['alpha', 'cubic-bezier']);

export function isBuiltin(name: string): name is BuiltinName | 'asset' {
  return BUILTIN_SET.has(name);
}

const ORDER = union([lit('asc'), lit('desc')]);
const NUMBER_STYLE = union(['decimal', 'compact', 'percent', 'currency'].map(lit));
const DATE_STYLE = union(['date', 'time', 'datetime', 'month_day', 'relative', 'iso'].map(lit));

/** Contextual (expected) type of argument `i` — used for enum literals such as `sort(xs, desc)`. */
export function builtinArgExpect(name: string, i: number): Type | undefined {
  switch (name) {
    case 'sort':
      return i === 1 ? ORDER : undefined;
    case 'sort_by':
      return i === 2 ? ORDER : undefined;
    case 'format_number':
      return i === 1 ? NUMBER_STYLE : i === 0 ? T_FLOAT : i === 2 ? T_STRING : undefined;
    case 'format_date':
      return i === 1 ? DATE_STYLE : undefined;
    case 'url':
      return undefined;
    case 'rgba':
      return i < 3 ? T_INT : T_FLOAT;
    case 'mix':
      return i < 2 ? T_COLOR : T_FLOAT;
    default:
      return undefined;
  }
}

export interface BuiltinIssue {
  code: string;
  /** Argument index or -1 for the whole call. */
  arg: number;
  message: string;
}

export function builtinArity(name: string): { min: number; max: number } {
  if (name === 'asset') return { min: 1, max: 1 };
  const b = BUILTINS[name as BuiltinName];
  return b ? { min: b.minArgs, max: b.maxArgs } : { min: 0, max: 0 };
}

export function builtinSignatures(name: string): string[] {
  if (name === 'asset') return ['asset(path: string) -> image | video | audio | asset'];
  return BUILTINS[name as BuiltinName]?.signatures ?? [];
}

export function builtinSummary(name: string): string {
  if (name === 'asset') return 'Reference an uploaded project asset (compile-time only; type by extension).';
  return BUILTINS[name as BuiltinName]?.summary ?? '';
}

function elemOf(t: Type): Type | undefined {
  const s = strip(t);
  if (s.k === 'list') return s.of;
  if (s.k === 'unknown') return T_UNKNOWN;
  return undefined;
}

function recordOf(t: Type): Record<string, Type> | undefined {
  const s = strip(t);
  return s.k === 'record' ? s.fields : undefined;
}

/**
 * Type a builtin call. `fieldArg(i)` returns the constant string of argument `i` (for literal field arguments) or
 * undefined if it is not a string literal.
 */
export function typeBuiltin(name: string, args: Type[], fieldArg: (i: number) => string | undefined, issues: BuiltinIssue[]): Type {
  const n = args.length;
  const mismatch = (i: number, expected: string): void => {
    issues.push({ code: 'WV3005', arg: i, message: `type mismatch: expected \`${expected}\`, found \`${typeToString(args[i]!)}\`` });
  };
  const need = (i: number, t: Type, label = typeToString(t)): boolean => {
    const a = args[i];
    if (a === undefined) return true;
    if (assignable(a, t)) return true;
    if (isOptional(a) && assignable(nonOpt(a), t)) {
      issues.push({ code: 'WV3020', arg: i, message: `\`${typeToString(nonOpt(a))}?\` may be \`none\`; expected \`${typeToString(t)}\` (use \`??\` or \`if_none\`)` });
      return false;
    }
    mismatch(i, label);
    return false;
  };
  const field = (i: number, recT: Type | undefined): Type | undefined => {
    const f = fieldArg(i);
    if (f === undefined) {
      issues.push({ code: 'WV3046', arg: i, message: `argument ${i + 1} of \`${name}\` must be a constant field name` });
      return undefined;
    }
    if (!recT || isUnknown(recT)) return T_UNKNOWN;
    const fs = recordOf(recT);
    if (!fs) {
      issues.push({ code: 'WV3005', arg: 0, message: `type mismatch: expected \`list<record>\`, found \`list<${typeToString(recT)}>\`` });
      return undefined;
    }
    const ft = fs[f];
    if (!ft) {
      issues.push({ code: 'WV3047', arg: i, message: `\`${f}\` is not a field of \`${typeToString(recT)}\`` });
      return undefined;
    }
    return ft;
  };
  const a0 = args[0] ?? T_UNKNOWN;
  switch (name) {
    case 'len':
      if (!(isPrim(a0, 'string', 'url') || elemOf(a0) || strip(a0).k === 'map' || strip(a0).k === 'record' || isUnknown(a0))) mismatch(0, 'string | list<T> | map<T>');
      return T_INT;
    case 'upper':
    case 'lower':
    case 'trim':
      need(0, T_STRING);
      return T_STRING;
    case 'concat': {
      if (args.every((a) => assignable(a, T_STRING))) return T_STRING;
      if (args.every((a) => elemOf(a) !== undefined)) {
        let el: Type | undefined = T_UNKNOWN;
        for (const a of args) el = el && lub(el, elemOf(a)!);
        if (!el) {
          issues.push({ code: 'WV3005', arg: -1, message: 'type mismatch: `concat` lists have different element types' });
          return list(T_UNKNOWN);
        }
        return list(el);
      }
      issues.push({ code: 'WV3005', arg: -1, message: 'type mismatch: `concat` takes only strings or only lists' });
      return T_UNKNOWN;
    }
    case 'join':
      need(0, list(T_STRING));
      need(1, T_STRING);
      return T_STRING;
    case 'split':
      need(0, T_STRING);
      need(1, T_STRING);
      return list(T_STRING);
    case 'contains': {
      if (assignable(a0, T_STRING)) need(1, T_STRING);
      else if (elemOf(a0)) {
        const el = elemOf(a0)!;
        if (args[1] && !assignable(args[1], el) && !assignable(el, args[1])) mismatch(1, typeToString(el));
      } else if (strip(a0).k === 'map' || strip(a0).k === 'record') need(1, T_STRING);
      else mismatch(0, 'string | list<T> | map<T>');
      return T_BOOL;
    }
    case 'starts_with':
    case 'ends_with':
      need(0, T_STRING);
      need(1, T_STRING);
      return T_BOOL;
    case 'replace':
      need(0, T_STRING);
      need(1, T_STRING);
      need(2, T_STRING);
      return T_STRING;
    case 'slice': {
      need(1, T_INT);
      if (n > 2) need(2, opt(T_INT));
      if (assignable(a0, T_STRING)) return T_STRING;
      if (elemOf(a0)) return a0;
      mismatch(0, 'string | list<T>');
      return T_UNKNOWN;
    }
    case 'reverse':
      if (assignable(a0, T_STRING)) return T_STRING;
      if (elemOf(a0)) return a0;
      mismatch(0, 'string | list<T>');
      return T_UNKNOWN;
    case 'min':
    case 'max': {
      if (n === 1 && elemOf(a0)) {
        const el = elemOf(a0)!;
        if (!isNumeric(el) && !isUnknown(el)) mismatch(0, 'list<int> | list<float>');
        return opt(isPrim(el, 'int') ? T_INT : T_FLOAT);
      }
      let allInt = true;
      args.forEach((a, i) => {
        if (!isNumeric(a) && !isUnknown(a)) mismatch(i, 'int | float');
        if (!isPrim(a, 'int')) allInt = false;
      });
      return allInt ? T_INT : T_FLOAT;
    }
    case 'abs':
      if (!isNumeric(a0) && !isUnknown(a0)) mismatch(0, 'int | float');
      return isPrim(a0, 'int') ? T_INT : T_FLOAT;
    case 'round':
      need(0, T_FLOAT);
      if (n > 1) {
        need(1, T_INT);
        return T_FLOAT;
      }
      return T_INT;
    case 'floor':
    case 'ceil':
      need(0, T_FLOAT);
      return T_INT;
    case 'clamp': {
      let allInt = true;
      args.forEach((a, i) => {
        if (!isNumeric(a) && !isUnknown(a)) mismatch(i, 'int | float');
        if (!isPrim(a, 'int')) allInt = false;
      });
      return allInt ? T_INT : T_FLOAT;
    }
    case 'format_number':
      need(0, T_FLOAT);
      if (n > 1) need(1, NUMBER_STYLE, '"decimal" | "compact" | "percent" | "currency"');
      if (n > 2) need(2, T_STRING);
      return T_STRING;
    case 'format_date':
      if (!assignable(a0, T_INT) && !assignable(a0, T_STRING)) mismatch(0, 'int | string');
      if (n > 1) need(1, DATE_STYLE, '"date" | "time" | "datetime" | "month_day" | "relative" | "iso"');
      return T_STRING;
    case 'now':
      return T_INT;
    case 'today':
      return T_STRING;
    case 'url':
      need(0, T_STRING);
      return T_URL;
    case 'rgba':
      need(0, T_INT);
      need(1, T_INT);
      need(2, T_INT);
      if (n > 3) need(3, T_FLOAT);
      return T_COLOR;
    case 'mix':
      need(0, T_COLOR);
      need(1, T_COLOR);
      need(2, T_FLOAT);
      return T_COLOR;
    case 'if_none': {
      const inner = nonOpt(a0);
      if (args[1] && !assignable(args[1], inner)) {
        const l = lub(inner, args[1]);
        if (!l) mismatch(1, typeToString(inner));
        return l ?? inner;
      }
      return inner;
    }
    case 'is_none':
      return T_BOOL;
    case 'range':
      args.forEach((_, i) => need(i, T_INT));
      return list(T_INT);
    case 'keys': {
      const s = strip(a0);
      if (s.k !== 'map' && s.k !== 'record' && !isUnknown(a0)) mismatch(0, 'map<T>');
      return list(T_STRING);
    }
    case 'values': {
      const s = strip(a0);
      if (s.k === 'map') return list(s.of);
      if (s.k === 'record') {
        let el: Type | undefined = T_UNKNOWN;
        for (const f of Object.values(s.fields)) el = el && lub(el, f);
        return list(el ?? T_UNKNOWN);
      }
      if (!isUnknown(a0)) mismatch(0, 'map<T>');
      return list(T_UNKNOWN);
    }
    case 'count': {
      const el = elemOf(a0);
      if (!el) {
        mismatch(0, 'list<bool> | list<R>');
        return T_INT;
      }
      if (n === 1) {
        if (!assignable(el, T_BOOL)) mismatch(0, 'list<bool>');
        return T_INT;
      }
      if (n === 2) {
        issues.push({ code: 'WV3012', arg: -1, message: '`count` expects 1 or 3 argument(s), got 2' });
        return T_INT;
      }
      const ft = field(1, el);
      if (ft && args[2] && !assignable(args[2], ft) && !assignable(ft, args[2])) mismatch(2, typeToString(ft));
      return T_INT;
    }
    case 'sum': {
      const el = elemOf(a0);
      if (!el) {
        mismatch(0, 'list<int> | list<float>');
        return T_FLOAT;
      }
      if (n === 1) {
        if (!isNumeric(el) && !isUnknown(el)) mismatch(0, 'list<int> | list<float>');
        return isPrim(el, 'int') ? T_INT : T_FLOAT;
      }
      const ft = field(1, el);
      if (!ft) return T_UNKNOWN;
      if (!isNumeric(nonOpt(ft)) && !isUnknown(ft)) {
        issues.push({ code: 'WV3005', arg: 1, message: `type mismatch: expected a numeric field, found \`${typeToString(ft)}\`` });
      }
      return ft && isPrim(nonOpt(ft), 'int') ? T_INT : T_FLOAT;
    }
    case 'sort': {
      const el = elemOf(a0);
      if (!el || !(isPrim(el, 'int', 'float', 'string') || isUnknown(el))) mismatch(0, 'list<int> | list<float> | list<string>');
      if (n > 1) need(1, ORDER, '"asc" | "desc"');
      return a0;
    }
    case 'sort_by': {
      const el = elemOf(a0);
      if (!el) mismatch(0, 'list<R>');
      else field(1, el);
      if (n > 2) need(2, ORDER, '"asc" | "desc"');
      return a0;
    }
    case 'filter_by': {
      const el = elemOf(a0);
      if (!el) {
        mismatch(0, 'list<R>');
        return a0;
      }
      const ft = field(1, el);
      if (ft && args[2] && !assignable(args[2], ft) && !assignable(ft, args[2])) mismatch(2, typeToString(ft));
      return a0;
    }
    case 'first':
    case 'last': {
      const el = elemOf(a0);
      if (!el) {
        mismatch(0, 'list<T>');
        return T_UNKNOWN;
      }
      return opt(el);
    }
    case 'str':
      if (!isPrintable(a0)) issues.push({ code: 'WV3038', arg: 0, message: `\`${typeToString(a0)}\` cannot be converted to text` });
      return T_STRING;
    case 'to_int':
      if (!assignable(a0, T_STRING) && !assignable(a0, T_FLOAT)) mismatch(0, 'string | float');
      return opt(T_INT);
    case 'to_float':
      if (!assignable(a0, T_STRING) && !assignable(a0, T_INT) && !assignable(a0, T_FLOAT)) mismatch(0, 'string | int');
      return opt(T_FLOAT);
    case 'px':
      need(0, T_FLOAT);
      return T_LENGTH;
    default:
      return T_UNKNOWN;
  }
}
