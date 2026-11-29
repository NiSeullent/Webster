'use client';
/**
 * Code Mode: CodeMirror 6 with Webster View highlighting, live diagnostics (from the worker compile), completion,
 * hover, signature help, go-to-definition (F12 / Mod-click), rename (F2) and format (Shift-Alt-F) through the
 * language service. Undo/redo are the Studio's (shared with Visual and AI Mode), not CodeMirror's.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentOnInput } from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, hoverTooltip, keymap, lineNumbers } from '@codemirror/view';
import type { Diagnostic } from '@webster/wir';
import { LineMap } from '@webster/wview-lang';
import type { Studio } from '@webster/studio-core';
import type { LanguageBridge } from './bridge';
import { wviewHighlighting, wviewStreamLanguage } from './wviewLanguage';
import s from './studio.module.css';

export interface CodeEditorProps {
  studio: Studio;
  bridge: LanguageBridge;
  path: string;
  source: string;
  diagnostics: readonly Diagnostic[];
  /** Jump request: UTF-16 offset to reveal. */
  reveal?: { offset: number; nonce: number } | null;
  onCursor?: (offset: number) => void;
  onNavigate?: (path: string, offset: number) => void;
  onStatus?: (msg: string) => void;
}

const KIND_TYPE: Record<string, string> = { keyword: 'keyword', component: 'class', property: 'property', event: 'method', value: 'variable', enum: 'enum', token: 'constant', function: 'function', action: 'function', page: 'namespace', type: 'type', module: 'namespace', snippet: 'text' };

export function CodeEditor(props: CodeEditorProps): ReactNode {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const applyingExternal = useRef(false);
  const [signature, setSignature] = useState<string | null>(null);

  useEffect(() => {
    const p = () => latest.current;
    const completion = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
      const word = ctx.matchBefore(/[$A-Za-z_][\w.]*/);
      if (!word && !ctx.explicit && !/[(,:\s]$/.test(ctx.state.sliceDoc(Math.max(0, ctx.pos - 1), ctx.pos))) return null;
      await p().bridge.sync(p().studio);
      const items = await p().bridge.client.request({ op: 'completions', file: p().path, offset: ctx.pos });
      const from = word ? word.from + (word.text.lastIndexOf('.') + 1) : ctx.pos;
      return {
        from,
        options: items.slice(0, 200).map((i) => ({
          label: i.label,
          type: KIND_TYPE[i.kind] ?? 'text',
          ...(i.detail ? { detail: i.detail } : {}),
          ...(i.documentation ? { info: i.documentation } : {}),
          ...(i.insertText && i.insertText !== i.label ? { apply: i.insertText } : {}),
        })),
        validFor: /^[\w$]*$/,
      };
    };
    const hover = hoverTooltip(async (_v, pos) => {
      await p().bridge.sync(p().studio);
      const h = await p().bridge.client.request({ op: 'hover', file: p().path, offset: pos });
      if (!h) return null;
      return {
        pos: h.span.start,
        end: h.span.end,
        above: true,
        create: () => {
          const dom = document.createElement('div');
          dom.className = s.hover!;
          dom.textContent = h.contents;
          return { dom };
        },
      };
    });
    const goToDefinition = async (pos: number) => {
      await p().bridge.sync(p().studio);
      const locs = await p().bridge.client.request({ op: 'definition', file: p().path, offset: pos });
      const l = locs[0];
      if (!l) {
        p().onStatus?.('No definition found');
        return;
      }
      p().onNavigate?.(l.file, l.span.start);
    };
    const renameAt = async (pos: number) => {
      const name = window.prompt('Rename to');
      if (!name) return;
      await p().bridge.sync(p().studio);
      const r = await p().bridge.client.request({ op: 'rename', file: p().path, offset: pos, newName: name });
      if (!r.ok) {
        p().onStatus?.(r.error);
        return;
      }
      const sources = p().studio.sources();
      const patch = Object.entries(r.edits).map(([file, edits]) => {
        let text = sources[file] ?? '';
        for (const e of [...edits].sort((a, b) => b.span.start - a.span.start)) text = text.slice(0, e.span.start) + e.newText + text.slice(e.span.end);
        return { path: file, content: text };
      });
      p().studio.applyPatch(patch, `Rename to ${name}`, 'code');
      p().onStatus?.(`Renamed in ${patch.length} file(s)`);
    };
    const formatDoc = async () => {
      await p().bridge.sync(p().studio);
      const r = await p().bridge.client.request({ op: 'format', file: p().path });
      if (!r.ok) p().onStatus?.('Fix the syntax errors before formatting');
      else if (r.changed) p().studio.setSource(p().path, r.text, { coalesce: false, label: 'Format' });
    };
    const studioKeys = keymap.of([
      { key: 'Mod-z', run: () => (p().studio.undo(), true), preventDefault: true },
      { key: 'Mod-Shift-z', run: () => (p().studio.redo(), true), preventDefault: true },
      { key: 'Mod-y', run: () => (p().studio.redo(), true), preventDefault: true },
      { key: 'F12', run: (v) => (void goToDefinition(v.state.selection.main.head), true) },
      { key: 'F2', run: (v) => (void renameAt(v.state.selection.main.head), true) },
      { key: 'Shift-Alt-f', run: () => (void formatDoc(), true), preventDefault: true },
    ]);
    const signatureAt = async (pos: number) => {
      await p().bridge.sync(p().studio);
      const sh = await p().bridge.client.request({ op: 'signature', file: p().path, offset: pos });
      const sig = sh?.signatures[sh.activeSignature ?? 0];
      setSignature(sig ? sig.label : null);
    };
    let sigTimer: ReturnType<typeof setTimeout> | undefined;
    const extensions: Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      lintGutter(),
      bracketMatching(),
      closeBrackets(),
      indentOnInput(),
      highlightSelectionMatches(),
      wviewStreamLanguage,
      wviewHighlighting,
      autocompletion({ override: [completion], activateOnTyping: true }),
      hover,
      studioKeys,
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...completionKeymap, indentWithTab]),
      EditorView.domEventHandlers({
        click: (e, v) => {
          if (!(e.metaKey || e.ctrlKey)) return false;
          const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos !== null) void goToDefinition(pos);
          return true;
        },
      }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !applyingExternal.current) {
          p().studio.setSource(p().path, u.state.doc.toString());
        }
        if (u.selectionSet || u.docChanged) {
          const head = u.state.selection.main.head;
          p().onCursor?.(head);
          clearTimeout(sigTimer);
          sigTimer = setTimeout(() => void signatureAt(head), 300);
        }
      }),
      EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { fontFamily: 'var(--studio-mono)' } }),
      // An explicit tabindex: the scroller's only content is keyboard reachable (axe scrollable-region-focusable).
      EditorView.contentAttributes.of({ 'aria-label': `Code editor: ${latest.current.path}`, 'data-testid': 'code-editor', tabindex: '0' }),
    ];
    const v = new EditorView({ state: EditorState.create({ doc: props.source, extensions }), parent: host.current! });
    view.current = v;
    return () => {
      clearTimeout(sigTimer);
      v.destroy();
      view.current = null;
    };
    // One editor per file path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.path]);

  // Changes from other modes (Visual, AI, undo) → replace the document, keep the cursor where possible.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    if (cur === props.source) return;
    let start = 0;
    while (start < cur.length && start < props.source.length && cur[start] === props.source[start]) start++;
    let endA = cur.length;
    let endB = props.source.length;
    while (endA > start && endB > start && cur[endA - 1] === props.source[endB - 1]) {
      endA--;
      endB--;
    }
    applyingExternal.current = true;
    v.dispatch({ changes: { from: start, to: endA, insert: props.source.slice(start, endB) } });
    applyingExternal.current = false;
  }, [props.source]);

  // Diagnostics → lint markers
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const text = v.state.doc.toString();
    const lm = new LineMap(text);
    const out: CmDiagnostic[] = [];
    for (const d of props.diagnostics) {
      if (d.file !== props.path) continue;
      const from = Math.min(text.length, lm.offsetAt(d.range.start.line, d.range.start.col));
      const to = Math.max(from, Math.min(text.length, lm.offsetAt(d.range.end.line, d.range.end.col)));
      out.push({ from, to, severity: d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warning' : 'info', message: `${d.code}: ${d.message}${d.hint ? `\n${d.hint}` : ''}`, source: 'wview' });
    }
    v.dispatch(setDiagnostics(v.state, out));
  }, [props.diagnostics, props.path, props.source]);

  useEffect(() => {
    const v = view.current;
    if (!v || !props.reveal) return;
    const pos = Math.min(props.reveal.offset, v.state.doc.length);
    v.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    v.focus();
  }, [props.reveal]);

  return (
    <div className={s.codeWrap}>
      <div ref={host} className={s.codeHost} />
      <div className={s.signature} aria-live="polite" data-testid="signature-help">
        {signature ?? 'F12 go to definition · F2 rename · Shift+Alt+F format · Ctrl+Space complete'}
      </div>
    </div>
  );
}
