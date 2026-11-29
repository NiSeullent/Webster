/**
 * AI Mode on the client: suggestions come from the server (`createAiSuggestion`, server/internal/ai), already
 * validated there (parse → types → security → viewport → sandboxed compile). The client shows a diff against the
 * current working copy and applies the patch only when the user clicks Apply — as one undoable `ai` transaction.
 * Nothing here saves a version or publishes.
 *
 * Staleness (A5.7, ADR-0870): a suggestion is computed against one working copy and carries, per changed file, the
 * SHA-256 of that file there (`base_hash`, null = the file did not exist). If the user edited one of those files
 * since, the whole-file patch would silently revert the edit and the applied combination was never validated:
 * `applySuggestion` refuses (`stale`) and leaves the working copy alone; the UI offers re-validation (the server
 * merges the change onto the current copy and validates it again) or regeneration.
 */
import { sha256Hex, utf8Encode } from '@webster/wir';
import { diffFiles, type FileDiff } from './diff.js';
import { isValidFilePath } from './files.js';
import type { Studio } from './studio.js';

export interface AiSuggestionFile {
  path: string;
  /** null = delete the file. */
  content: string | null;
  change: 'added' | 'modified' | 'deleted';
  /** SHA-256 hex of the file in the suggestion's base working copy; null = absent there. Missing/null on a
   *  modified/deleted file = a suggestion stored before base hashes existed (not checked). */
  base_hash?: string | null;
}

export interface AiSuggestionLike {
  id: string;
  status: 'ready' | 'rejected' | 'applied' | 'discarded';
  summary: string;
  files: readonly AiSuggestionFile[];
}

export type ApplySuggestionResult = { ok: true } | { ok: false; reason: 'stale'; paths: string[] };

/** SHA-256 (hex) of a source file as the server computes it (UTF-8 bytes). */
export function sourceHash(content: string): string {
  return sha256Hex(utf8Encode(content));
}

/** Hashes of the suggestion's changed paths in the current working copy (`decideAiSuggestion.current_files`). */
export function currentFileHashes(studio: Studio, s: AiSuggestionLike): { path: string; hash: string | null }[] {
  const src = studio.sources();
  return s.files.map((f) => ({ path: f.path, hash: f.path in src ? sourceHash(src[f.path]!) : null }));
}

/** Changed paths whose current content no longer matches the suggestion's base. */
export function staleFiles(studio: Studio, s: AiSuggestionLike): string[] {
  const src = studio.sources();
  const out: string[] = [];
  for (const f of s.files) {
    const base = f.base_hash ?? null;
    if (base === null && f.change !== 'added') continue; // legacy suggestion: no base recorded
    const exists = f.path in src;
    if (base === null ? exists : !exists || sourceHash(src[f.path]!) !== base) out.push(f.path);
  }
  return out;
}

/** Diff of the suggestion against the Studio's current working copy. */
export function reviewSuggestion(studio: Studio, s: AiSuggestionLike): FileDiff[] {
  const before = studio.sources();
  const after: Record<string, string> = { ...before };
  for (const f of s.files) {
    if (f.content === null) delete after[f.path];
    else after[f.path] = f.content;
  }
  return diffFiles(before, after).filter((d) => d.status !== 'unchanged');
}

/**
 * Apply a reviewed suggestion (user clicked Apply). Throws for suggestions that are not `ready` or carry invalid
 * paths; returns `stale` (and changes nothing) when the working copy changed since the suggestion's base.
 */
export function applySuggestion(studio: Studio, s: AiSuggestionLike): ApplySuggestionResult {
  if (s.status !== 'ready') throw new Error(`suggestion ${s.id} is ${s.status}`);
  for (const f of s.files) if (!isValidFilePath(f.path)) throw new Error(`invalid path in suggestion: ${f.path}`);
  const stale = staleFiles(studio, s);
  if (stale.length) return { ok: false, reason: 'stale', paths: stale };
  studio.applyPatch(
    s.files.map((f) => ({ path: f.path, content: f.content })),
    `AI: ${s.summary.slice(0, 80) || 'suggestion'}`,
    'ai',
  );
  return { ok: true };
}
