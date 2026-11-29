'use client';
/**
 * Simple Mode form, AI Mode chat and the diff viewer shared by AI review and version comparison.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Schema } from '@webster/sdk';
import { SIMPLE_GROUPS, applySuggestion, hunks, reviewSuggestion, setSimpleField, simpleFields, type FileDiff, type Studio, type StudioState } from '@webster/studio-core';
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

export function AiPanel({ studio, siteId, page, onError, onApplied }: { studio: Studio; siteId: string; page: string | null; onError: (m: string) => void; onApplied: () => void }): ReactNode {
  const [status, setStatus] = useState<Schema<'AiStatus'> | null>(null);
  const [history, setHistory] = useState<Suggestion[]>([]);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Suggestion | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const refreshStatus = () =>
    browserApi()
      .call('getAiStatus')
      .then(setStatus)
      .catch(() => undefined);
  useEffect(() => {
    void refreshStatus();
    browserApi()
      .call('listAiSuggestions', { path: { siteId }, query: { limit: 20 } })
      .then((p) => setHistory([...p.items].reverse()))
      .catch(() => undefined);
  }, [siteId]);
  useEffect(() => {
    // scrollIntoView returns a Promise in recent browsers: never return it from an effect
    void listRef.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [history.length]);

  async function ask(e?: { preventDefault(): void }) {
    e?.preventDefault();
    const text = prompt.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const st = studio.getState();
      const files = Object.values(st.files).map((f) => ({ path: f.path, content: f.source }));
      const body: Schema<'AiSuggestionCreate'> = { prompt: text, files };
      if (page) body.focus_page = page;
      const sug = await browserApi().call('createAiSuggestion', { path: { siteId }, body });
      setHistory((h) => [...h, sug]);
      setPrompt('');
      if (sug.status === 'ready') setReview(sug);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
      void refreshStatus();
    }
  }

  async function decide(sug: Suggestion, decision: 'applied' | 'discarded') {
    try {
      if (decision === 'applied') applySuggestion(studio, sug);
      const upd = await browserApi().call('decideAiSuggestion', { path: { siteId, suggestionId: sug.id }, body: { decision } });
      setHistory((h) => h.map((x) => (x.id === upd.id ? upd : x)));
      setReview(null);
      if (decision === 'applied') onApplied();
    } catch (err) {
      onError(errorMessage(err));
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
        <div className={s.review} data-testid="ai-review">
          <h3 className={s.groupTitle}>Review: {review.summary}</h3>
          <DiffView diffs={diffs} testId="ai-diff" />
          {review.diagnostics.length > 0 && <p className={s.muted}>{review.diagnostics.length} non-blocking note(s) from the compiler.</p>}
          <div className={s.actionsRow}>
            <Button variant="primary" onClick={() => decide(review, 'applied')} data-testid="ai-apply">
              Apply
            </Button>
            <Button variant="ghost" onClick={() => decide(review, 'discarded')}>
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
        <Button type="submit" variant="primary" loading={busy} disabled={!prompt.trim()} data-testid="ai-send">
          Send
        </Button>
      </form>
    </div>
  );
}
