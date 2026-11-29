/**
 * Runtime diagnostics (runtime.md §9). Every code of the table is defined here with its severity and an English
 * message template. Messages never contain viewer data or expression values (R-9.3).
 */
import type { DiagnosticSeverity, RuntimeDiagnostic, SourceSpan } from '@webster/wir';

export const WR_CODES = {
  WR1001: { severity: 'error', message: 'Runtime type fault' },
  WR1002: { severity: 'warning', message: 'Arithmetic fault (language fallback used)' },
  WR1003: { severity: 'warning', message: 'Index out of range or absent optional access' },
  WR1100: { severity: 'error', message: 'Evaluation step budget exceeded' },
  WR1101: { severity: 'error', message: 'List or string size limit exceeded' },
  WR2001: { severity: 'error', message: 'emit/call depth exceeded' },
  WR2002: { severity: 'error', message: 'Invalid set/append/remove path' },
  WR2003: { severity: 'error', message: 'Statement budget exceeded' },
  WR2010: { severity: 'info', message: 'navigate target unavailable' },
  WR3001: { severity: 'warning', message: 'invoke arguments failed validation' },
  WR3002: { severity: 'warning', message: 'Effect without user activation' },
  WR3003: { severity: 'info', message: 'Client-side action throttle' },
  WR3010: { severity: 'info', message: 'Re-entrant dispatch dropped' },
  WR3020: { severity: 'warning', message: 'URL blocked by policy' },
  WR3030: { severity: 'error', message: 'Host contract violation' },
  WR4001: { severity: 'warning', message: 'Duplicate sibling key' },
  WR4002: { severity: 'error', message: 'Unknown component type in renderer' },
  WR4003: { severity: 'warning', message: 'Invalid prop value for component' },
  WR4004: { severity: 'warning', message: 'Page exceeds 5 000 nodes' },
  WR4005: { severity: 'error', message: 'Renderer exception in subtree' },
  WR5001: { severity: 'error', message: 'Bundle integrity mismatch' },
  WR5002: { severity: 'error', message: 'Unsupported WIR / runtime version' },
  WR5003: { severity: 'error', message: 'WIR validation failed' },
  WR5004: { severity: 'error', message: 'Bundle size / decompression failure' },
  WR5005: { severity: 'error', message: 'Bundle site/build id mismatch' },
  WR5006: { severity: 'error', message: 'Required component not supported' },
  WR5007: { severity: 'warning', message: 'Snapshot restore failed' },
} as const satisfies Record<string, { severity: DiagnosticSeverity; message: string }>;

export type WrCode = keyof typeof WR_CODES;

/** An evaluation fault (thrown inside the evaluator, caught by the nearest fallback site). */
export class EvalFault extends Error {
  constructor(
    public readonly code: 'WR1001' | 'WR1002' | 'WR1003' | 'WR1100' | 'WR1101',
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = 'EvalFault';
  }
  /** Budget faults escalate to the enclosing error boundary instead of a local fallback. */
  get isBudget(): boolean {
    return this.code === 'WR1100' || this.code === 'WR1101';
  }
}

/** A statement fault: aborts the current handler segment (runtime.md R-6.2). */
export class StmtFault extends Error {
  constructor(
    public readonly code: 'WR2001' | 'WR2002' | 'WR2003' | 'WR1001' | 'WR1002' | 'WR1003' | 'WR1100' | 'WR1101',
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = 'StmtFault';
  }
}

export interface DiagnosticSink {
  report(code: WrCode, opts?: { pageId?: string; nodeKey?: string; detail?: string; source?: SourceSpan; data?: Record<string, string | number | boolean> }): void;
}

/**
 * Deduplicating reporter: each diagnostic is delivered once per (code, buildId, nodeKey) per session (R-9.1).
 * Failures of `host.reportDiagnostic` are swallowed (fire-and-forget).
 */
export class DiagnosticReporter implements DiagnosticSink {
  private readonly seen = new Set<string>();
  readonly log: RuntimeDiagnostic[] = [];
  constructor(
    private readonly deliver: (d: RuntimeDiagnostic) => void,
    private readonly ids: () => { siteId?: string; buildId?: string },
    private readonly keepLog = 200,
  ) {}

  report(code: WrCode, opts: { pageId?: string; nodeKey?: string; detail?: string; source?: SourceSpan; data?: Record<string, string | number | boolean> } = {}): void {
    const { siteId, buildId } = this.ids();
    const dedupe = `${code}|${buildId ?? ''}|${opts.pageId ?? ''}|${opts.nodeKey ?? ''}`;
    if (this.seen.has(dedupe)) return;
    this.seen.add(dedupe);
    const spec = WR_CODES[code];
    const d: RuntimeDiagnostic = {
      code: code as `WR${number}`,
      severity: spec.severity,
      message: opts.detail ? `${spec.message}: ${opts.detail}` : spec.message,
      ...(siteId ? { siteId } : {}),
      ...(buildId ? { buildId } : {}),
      ...(opts.pageId !== undefined ? { pageId: opts.pageId } : {}),
      ...(opts.nodeKey !== undefined ? { nodeKey: opts.nodeKey } : {}),
      ...(opts.source ? { source: opts.source } : {}),
      ...(opts.data ? { data: opts.data } : {}),
    };
    if (this.log.length < this.keepLog) this.log.push(d);
    try {
      this.deliver(d);
    } catch {
      /* fire-and-forget */
    }
  }
}
