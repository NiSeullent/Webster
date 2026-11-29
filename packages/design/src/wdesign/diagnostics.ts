/** Design diagnostics (design.md §15, range WV4001–WV4099) plus the few lexical/grammar codes the light parser reports. */

export type Severity = 'error' | 'warning' | 'info';

export interface SourcePos {
  /** 1-based line. */
  readonly line: number;
  /** 1-based column (code points). */
  readonly col: number;
}

export interface DesignDiagnostic {
  readonly code: string;
  readonly severity: Severity;
  readonly message: string;
  readonly file?: string;
  readonly pos?: SourcePos;
}

/** Severity of every design code this package emits (design.md §15). */
export const DESIGN_CODES: Readonly<Record<string, Severity>> = {
  WV4001: 'error',
  WV4002: 'error',
  WV4003: 'error',
  WV4004: 'error',
  WV4005: 'error',
  WV4006: 'error',
  WV4007: 'error',
  WV4008: 'error',
  WV4009: 'error',
  WV4010: 'error',
  WV4011: 'error',
  WV4020: 'warning',
  WV4021: 'error',
  WV4022: 'warning',
  WV4030: 'warning',
  WV4031: 'warning',
  WV4032: 'error',
  WV4033: 'warning',
  WV4034: 'error',
  WV4035: 'warning',
  WV4040: 'info',
  WV4041: 'warning',
  // Lexical / grammar codes from language.md §14 that the light parser can raise.
  WV1001: 'error',
  WV1002: 'error',
  WV1003: 'error',
  WV1004: 'error',
  WV1006: 'error',
  WV1007: 'error',
  WV1008: 'error',
  WV1009: 'error',
  WV2001: 'error',
  WV2002: 'error',
  WV2003: 'error',
  WV2006: 'error',
};

export function diag(code: string, message: string, pos?: SourcePos, file?: string): DesignDiagnostic {
  const severity = DESIGN_CODES[code] ?? 'error';
  const d: { code: string; severity: Severity; message: string; pos?: SourcePos; file?: string } = {
    code,
    severity,
    message,
  };
  if (pos) d.pos = pos;
  if (file) d.file = file;
  return d;
}

export class DesignSyntaxError extends Error {
  constructor(readonly diagnostic: DesignDiagnostic) {
    super(`${diagnostic.code} ${diagnostic.message}${diagnostic.pos ? ` at ${diagnostic.pos.line}:${diagnostic.pos.col}` : ''}`);
  }
}
