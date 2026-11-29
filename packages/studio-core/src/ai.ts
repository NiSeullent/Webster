/**
 * AI Mode on the client: suggestions come from the server (`createAiSuggestion`, server/internal/ai), already
 * validated there (parse → types → security → viewport → sandboxed compile). The client shows a diff against the
 * current working copy and applies the patch only when the user clicks Apply — as one undoable `ai` transaction.
 * Nothing here saves a version or publishes.
 */
import { diffFiles, type FileDiff } from './diff.js';
import { isValidFilePath } from './files.js';
import type { Studio } from './studio.js';

export interface AiSuggestionFile {
  path: string;
  /** null = delete the file. */
  content: string | null;
  change: 'added' | 'modified' | 'deleted';
}

export interface AiSuggestionLike {
  id: string;
  status: 'ready' | 'rejected' | 'applied' | 'discarded';
  summary: string;
  files: readonly AiSuggestionFile[];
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

/** Apply a reviewed suggestion (user clicked Apply). Throws for suggestions that are not `ready`. */
export function applySuggestion(studio: Studio, s: AiSuggestionLike): void {
  if (s.status !== 'ready') throw new Error(`suggestion ${s.id} is ${s.status}`);
  for (const f of s.files) if (!isValidFilePath(f.path)) throw new Error(`invalid path in suggestion: ${f.path}`);
  studio.applyPatch(
    s.files.map((f) => ({ path: f.path, content: f.content })),
    `AI: ${s.summary.slice(0, 80) || 'suggestion'}`,
    'ai',
  );
}
