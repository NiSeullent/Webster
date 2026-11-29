'use client';
/**
 * Simple Mode form, AI Mode chat and the diff viewer shared by AI review and version comparison.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isApiError, type Schema } from '@webster/sdk';
import { SIMPLE_GROUPS, applySuggestion, currentFileHashes, hunks, reviewSuggestion, setSimpleField, simpleFields, staleFiles, type FileDiff, type Studio, type StudioState } from '@webster/studio-core';
import { Badge, Button, TextArea } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { errorMessage } from '@/lib/api/QueryState';
import s from './studio.module.css';

// ---------------------------------------------------------------------------------------------------------------
// Simple Mode
// ---------------------------------------------------------------------------------------------------------------

export function SimplePanel({ studio, state, path, onError }: { studio: Studio; state: StudioState; path: string; onError: (m: string) => void }): ReactNode {
  const file = state.files[path];
  const fields = useMemo(() => (file ? simpleFields(file.ast) : []), [file]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  if (!file) return null;
  if (!fields.length) {
    return <p className={s.muted}>This site has no Simple fields. Use Visual or Code Mode to edit it, or create a site from a template.</p>;
  }
  const commit = (key: string, value: string) => {
    const r = setSimpleField(studio, path, key, value);
    if (!r.ok) onError(r.error ?? 'Could not update the text');
    setDrafts(({ [key]: _, ...rest }) => rest);
  };
  return (
    <form className={s.stack} onSubmit={(e) => e.preventDefault()} aria-label="Simple editor">
      {SIMPLE_GROUPS.map((g) => {
        const fs = fields.filter((f) => f.group === g.id);
        if (!fs.length) return null;
        return (
          <fieldset key={g.id} className={s.fieldset}>
            <legend>
              {g.labelKo} · {g.label}
            </legend>
            <p className={s.hint}>{g.description}</p>
            {fs.map((f) => {
              const value = drafts[f.key] ?? f.value;
              const common = {
                value,
                disabled: f.locked,
                onChange: (e: { target: { value: string } }) => setDrafts((d) => ({ ...d, [f.key]: e.target.value })),
                onBlur: () => drafts[f.key] !== undefined && commit(f.key, drafts[f.key]!),
                'data-testid': `simple-${f.key}`,
              };
              return f.multiline ? (
                <TextArea key={f.key} label={f.label} rows={3} hint={f.locked ? 'Computed in code — edit in Code Mode' : undefined} {...common} />
              ) : (
                <label key={f.key} className={s.field}>
                  <span>{f.label}</span>
                  <input {...common} onKeyDown={(e) => e.key === 'Enter' && drafts[f.key] !== undefined && commit(f.key, drafts[f.key]!)} />
                  {f.locked && <span className={s.hint}>Computed in code — edit in Code Mode</span>}
                </label>
              );
            })}
          </fieldset>
        );
      })}
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Diff view
// ---------------------------------------------------------------------------------------------------------------

export function DiffView({ diffs, testId }: { diffs: readonly FileDiff[]; testId?: string }): ReactNode {
  if (!diffs.length) return <p className={s.muted}>No differences.</p>;
  return (
    <div className={s.diff} data-testid={testId}>
      {diffs.map((d) => (
        <section key={d.path}>
          <h4 className={s.diffFile}>
            {d.path} <Badge tone={d.status === 'added' ? 'success' : d.status === 'removed' ? 'danger' : 'neutral'}>{d.status}</Badge>{' '}
            <span className={s.add}>+{d.added}</span> <span className={s.del}>−{d.removed}</span>
          </h4>
          <pre className={s.diffBody}>
            {hunks(d.lines, 2).map((l, i) =>
              l.op === 'skip' ? (
                <div key={i} className={s.diffSkip}>
                  ⋯ {l.count} unchanged line{l.count === 1 ? '' : 's'}
                </div>
              ) : (
                <div key={i} className={l.op === 'add' ? s.diffAdd : l.op === 'del' ? s.diffDel : undefined}>
                  {l.op === 'add' ? '+ ' : l.op === 'del' ? '− ' : '  '}
                  {l.text}
                </div>
              ),
            )}
          </pre>
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// AI Mode
// ---------------------------------------------------------------------------------------------------------------

type Suggestion = Schema<'AiSuggestion'>;

/** The suggestion under review survives mode switches and reloads (restored with getAiSuggestion). */
const pendingKey = (siteId: string) => `wv:ai-review:${siteId}`;
function rememberPending(siteId: string, id: string | null): void {
  try {
    if (id) window.localStorage.setItem(pendingKey(siteId), id);
    else window.localStorage.removeItem(pendingKey(siteId));
  } catch {
    /* storage unavailable */
  }
}
function pendingId(siteId: string): string | null {
  try {
    return window.localStorage.getItem(pendingKey(siteId));
  } catch {
    return null;
  }
}

interface Stale {
  suggestion: Suggestion;
  paths: string[];
  /** Re-validation is impossible (the user's edits overlap the AI's change): only regenerating helps. */
  conflict: boolean;
}

export function AiPanel({ studio, siteId, page, onError, onApplied }: { studio: Studio; siteId: string; page: string | null; onError: (m: string) => void; onApplied: () => void }): ReactNode {
  const [status, setStatus] = useState<Schema<'AiStatus'> | null>(null);
  const [history, setHistory] = useState<Suggestion[]>([]);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState<null | 'ask' | 'apply' | 'revalidate' | 'regenerate'>(null);
  const [review, setReviewState] = useState<Suggestion | null>(null);
  const [stale, setStale] = useState<Stale | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const setReview = (s: Suggestion | null) => {
    setReviewState(s);
    setStale(null);
    rememberPending(siteId, s && s.status === 'ready' ? s.id : null);
  };
  const upsert = (s: Suggestion) => setHistory((h) => (h.some((x) => x.id === s.id) ? h.map((x) => (x.id === s.id ? s : x)) : [...h, s]));

  const refreshStatus = () =>
    browserApi()
      .call('getAiStatus')
      .then(setStatus)
      .catch(() => undefined);
  useEffect(() => {
    void refreshStatus();
    browserApi()
      .call('listAiSuggestions', { path: { siteId }, query: { limit: 20 } })
      .then((p) => setHistory((h) => [...[...p.items].reverse().filter((x) => !h.some((y) => y.id === x.id)), ...h]))
      .catch(() => undefined);
    // A suggestion that was under review before a reload / mode switch comes back (getAiSuggestion).
    const id = pendingId(siteId);
    if (id) {
      browserApi()
        .call('getAiSuggestion', { path: { siteId, suggestionId: id } })
        .then((s) => {
          if (s.status === 'ready') {
            setReviewState(s);
            upsert(s);
          } else rememberPending(siteId, null);
        })
        .catch(() => rememberPending(siteId, null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId]);
  useEffect(() => {
    // scrollIntoView returns a Promise in recent browsers: never return it from an effect
    void listRef.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [history.length]);

  const workingCopy = () => Object.values(studio.getState().files).map((f) => ({ path: f.path, content: f.source }));

  async function create(text: string): Promise<Suggestion | null> {
    const body: Schema<'AiSuggestionCreate'> = { prompt: text, files: workingCopy() };
    if (page) body.focus_page = page;
    const sug = await browserApi().call('createAiSuggestion', { path: { siteId }, body });
    upsert(sug);
    if (sug.status === 'ready') setReview(sug);
    return sug;
  }

  async function ask(e?: { preventDefault(): void }) {
    e?.preventDefault();
    const text = prompt.trim();
    if (!text || busy) return;
    setBusy('ask');
    try {
      await create(text);
      setPrompt('');
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(null);
      void refreshStatus();
    }
  }

  /**
   * Apply (A5.7): only onto the working copy the suggestion was validated against. A changed working copy is
   * `stale` — locally (studio-core) and on the server (decideAiSuggestion with the current hashes) — and nothing is
   * overwritten; the user re-validates or regenerates.
   */
  async function apply(sug: Suggestion) {
    const local = staleFiles(studio, sug);
    if (local.length) {
      setStale({ suggestion: sug, paths: local, conflict: false });
      return;
    }
    setBusy('apply');
    try {
      const upd = await browserApi().call('decideAiSuggestion', { path: { siteId, suggestionId: sug.id }, body: { decision: 'applied', current_files: currentFileHashes(studio, sug) } });
      const r = applySuggestion(studio, sug);
      if (!r.ok) throw new Error('The project changed while applying.');
      upsert(upd);
      setReview(null);
      onApplied();
    } catch (err) {
      if (isApiError(err) && err.code === 'stale') {
        const paths = ((err.details as { paths?: string[] }).paths ?? []).filter((p) => typeof p === 'string');
        setStale({ suggestion: sug, paths, conflict: false });
      } else onError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function discard(sug: Suggestion) {
    try {
      const upd = await browserApi().call('decideAiSuggestion', { path: { siteId, suggestionId: sug.id }, body: { decision: 'discarded' } });
      upsert(upd);
      setReview(null);
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  /** Merge the AI's change onto the current working copy and validate it again on the server (no quota). */
  async function revalidate(sug: Suggestion) {
    setBusy('revalidate');
    try {
      const next = await browserApi().call('revalidateAiSuggestion', { path: { siteId, suggestionId: sug.id }, body: { files: workingCopy() } });
      upsert({ ...sug, status: 'discarded' });
      upsert(next);
      if (next.status === 'ready') setReview(next);
      else {
        setReview(null);
        onError(next.summary || 'The change no longer passes the checks on the current version. Regenerate it.');
      }
    } catch (err) {
      if (isApiError(err) && err.status === 409 && stale) setStale({ ...stale, conflict: true });
      else onError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  /** Ask again with the same request, on the current working copy. */
  async function regenerate(sug: Suggestion) {
    setBusy('regenerate');
    try {
      await browserApi()
        .call('decideAiSuggestion', { path: { siteId, suggestionId: sug.id }, body: { decision: 'discarded' } })
        .then(upsert)
        .catch(() => undefined);
      setReview(null);
      await create(sug.prompt);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(null);
      void refreshStatus();
    }
  }

  const diffs = review ? reviewSuggestion(studio, review) : [];
  return (
    <div className={s.ai} data-testid="ai-panel">
      <div className={s.aiProvider} data-testid="ai-provider">
        {status ? (
          <>
            <Badge tone={status.is_llm ? 'info' : 'warning'}>{status.is_llm ? 'LLM' : 'Not an LLM'}</Badge> {status.label}
            <div className={s.muted}>
              {status.quota.remaining} of {status.quota.daily_limit} requests left today · every result is compiled and checked on the server
            </div>
          </>
        ) : (
          'Loading assistant…'
        )}
      </div>
      <ol className={s.chat} ref={listRef} aria-label="AI conversation">
        {history.map((h) => (
          <li key={h.id} className={s.chatItem}>
            <div className={s.chatUser}>{h.prompt}</div>
            <div className={s.chatBot} data-status={h.status}>
              <Badge tone={h.status === 'ready' ? 'info' : h.status === 'applied' ? 'success' : h.status === 'rejected' ? 'danger' : 'neutral'}>{h.status}</Badge> {h.summary}
              {h.revalidated_from && <div className={s.muted}>Re-validated on your current version</div>}
              {h.attempts.length > 1 && <div className={s.muted}>{h.attempts.length} attempts: {h.attempts.map((a) => a.stage).join(' → ')}</div>}
              {h.status === 'rejected' && h.diagnostics.length > 0 && (
                <ul className={s.diagList}>
                  {h.diagnostics.slice(0, 4).map((d, i) => (
                    <li key={i}>
                      <code>{d.code}</code> {d.message}
                    </li>
                  ))}
                </ul>
              )}
              {h.status === 'ready' && review?.id !== h.id && (
                <Button size="sm" onClick={() => setReview(h)}>
                  Review changes
                </Button>
              )}
            </div>
          </li>
        ))}
        {history.length === 0 && <li className={s.muted}>Try “create a site about a small coffee shop”, “make page 2 more minimal” or “add a product section”.</li>}
      </ol>
      {review && (
        <div className={s.review} data-testid="ai-review" data-suggestion-id={review.id}>
          <h3 className={s.groupTitle}>Review: {review.summary}</h3>
          {stale && stale.suggestion.id === review.id ? (
            <div className={s.banner} role="alert" data-testid="ai-stale">
              <p>
                {stale.conflict
                  ? 'Your edits overlap this change, so it can’t be re-applied safely. Regenerate it from your current version.'
                  : `You changed ${stale.paths.join(', ') || 'the project'} after this suggestion was made. Applying it now would undo your edits, so nothing was applied.`}
              </p>
              <div className={s.actionsRow}>
                {!stale.conflict && (
                  <Button size="sm" variant="primary" onClick={() => revalidate(review)} loading={busy === 'revalidate'} data-testid="ai-revalidate">
                    Re-validate on my version
                  </Button>
                )}
                <Button size="sm" onClick={() => regenerate(review)} loading={busy === 'regenerate'} data-testid="ai-regenerate">
                  Regenerate
                </Button>
              </div>
            </div>
          ) : null}
          <DiffView diffs={diffs} testId="ai-diff" />
          {review.diagnostics.length > 0 && <p className={s.muted}>{review.diagnostics.length} non-blocking note(s) from the compiler.</p>}
          <div className={s.actionsRow}>
            <Button variant="primary" onClick={() => apply(review)} loading={busy === 'apply'} disabled={Boolean(stale && stale.suggestion.id === review.id)} data-testid="ai-apply">
              Apply
            </Button>
            <Button variant="ghost" onClick={() => discard(review)}>
              Discard
            </Button>
          </div>
        </div>
      )}
      <form className={s.aiForm} onSubmit={ask}>
        <TextArea
          label="Ask AI Mode"
          hideLabel
          rows={2}
          value={prompt}
          placeholder="Describe a change… (Enter to send)"
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask();
            }
          }}
          maxLength={2000}
          data-testid="ai-prompt"
        />
        <Button type="submit" variant="primary" loading={busy === 'ask'} disabled={!prompt.trim()} data-testid="ai-send">
          Send
        </Button>
      </form>
    </div>
  );
}
