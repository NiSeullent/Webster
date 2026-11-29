'use client';
/**
 * Webster Studio editor: one project, one AST, four ways in — Simple, Visual, Code and AI Mode — all reading and
 * writing the same @webster/studio-core state. Autosave (debounced putSiteFile with base revisions and conflict
 * resolution), local draft recovery, cross-mode undo/redo, versions, publish with explicit confirmation, and a live
 * preview compiled in a Web Worker and rendered by the real runtime in the viewport's Preview mode.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Diagnostic, WirNode } from '@webster/wir';
import { uploadMedia, type Schema } from '@webster/sdk';
import { LineMap, findNode } from '@webster/wview-lang';
import {
  Autosaver,
  DraftKeeper,
  Studio,
  applyDraft,
  diagnosticOffset,
  isValidFilePath,
  listPages,
  nodeAtPosition,
  pageOf,
  recoverableDraft,
  resolveRenderKey,
  simpleFields,
  spanLocation,
  type AutosaveState,
  type Draft,
  type DraftStore,
  type PreviewResult,
  type StudioBackend,
  type StudioMode,
} from '@webster/studio-core';
import { Badge, Button, IconButton, SegmentedControl, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useRealtime } from '@/lib/realtime';
import { QueryState, errorMessage } from '@/lib/api/QueryState';
import { LanguageBridge, usePreviewCompile, useStudioState } from './bridge';
// CodeMirror (~140 KiB gzip) is loaded only when Code Mode opens (docs/ops/performance.md, A10 Q1).
const CodeEditor = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })));
import { AiPanel, SimplePanel } from './Panels';
import { ManageSheet } from './ManageSheet';
import { DEFAULT_TOOLS, DEVICES, Preview, PreviewToolbar, type Device, type PreviewTools } from './Preview';
import { PublishDialog, SettingsSheet, VersionsSheet } from './Sheets';
import { Inspector, VisualSidebar, type ProjectAsset } from './VisualPanel';
import s from './studio.module.css';

type StudioSite = Schema<'StudioSite'>;

const MODES: { value: StudioMode; label: string }[] = [
  { value: 'simple', label: 'Simple' },
  { value: 'visual', label: 'Visual' },
  { value: 'code', label: 'Code' },
  { value: 'ai', label: 'AI' },
];

function localDrafts(): DraftStore {
  return {
    get: (k) => {
      try {
        return window.localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        window.localStorage.setItem(k, v);
      } catch {
        /* storage unavailable */
      }
    },
    remove: (k) => {
      try {
        window.localStorage.removeItem(k);
      } catch {
        /* storage unavailable */
      }
    },
  };
}

async function loadFiles(siteId: string): Promise<{ path: string; content: string; revision: number }[]> {
  const api = browserApi();
  const list = await api.call('listSiteFiles', { path: { siteId } });
  return Promise.all(
    list.items.map(async (m) => {
      const f = await api.call('getSiteFile', { path: { siteId, filePath: m.path } });
      return { path: f.path, content: f.content, revision: f.revision };
    }),
  );
}

function backendFor(siteId: string): StudioBackend {
  const api = browserApi();
  return {
    async putFile(path, content, base) {
      const r = await api.call('putSiteFile', { path: { siteId, filePath: path }, body: { content, base_revision: base } });
      return { revision: r.revision };
    },
    async deleteFile(path, base) {
      await api.call('deleteSiteFile', { path: { siteId, filePath: path }, query: { base_revision: base } });
    },
    async getFile(path) {
      try {
        const f = await api.call('getSiteFile', { path: { siteId, filePath: path } });
        return { content: f.content, revision: f.revision };
      } catch (e) {
        if ((e as { status?: number }).status === 404) return null;
        throw e;
      }
    },
  };
}

function useBoxSize(): [(el: HTMLDivElement | null) => void, { w: number; h: number }] {
  const [size, setSize] = useState({ w: 400, h: 700 });
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    if (!el) return;
    ro.current = new ResizeObserver(([e]) => e && setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.current.observe(el);
  }, []);
  return [ref, size];
}

type BuildStatus = Schema<'StudioBuildStatus'>;

function statusOf(b: Schema<'Build'>): BuildStatus {
  return {
    build_id: b.id,
    kind: b.kind,
    status: b.status,
    error_count: b.error_count ?? 0,
    warning_count: b.warning_count ?? 0,
    completed_at: b.finished_at ?? new Date().toISOString(),
  };
}

/**
 * Server check: the latest server build of the project. Starts from `StudioSite.last_build` (the sites module's
 * Studio status cache) and follows `build.completed` frames on /v1/ws (publish-dialog checks, publishes, and the
 * asynchronous check this chip starts with `compileSite wait=false`). The synchronous publish path is unchanged.
 */
function ServerCheck(props: { siteId: string; initial: BuildStatus | null; flush: () => Promise<void>; onError: (m: string) => void }): ReactNode {
  const rt = useRealtime();
  const [last, setLast] = useState<BuildStatus | null>(props.initial);
  const [pending, setPending] = useState<string | null>(null);
  const { siteId } = props;
  useEffect(() => {
    if (!rt) return;
    return rt.on('build.completed', ({ data: d }) => {
      if (d.site_id !== siteId) return;
      if (d.build.status !== 'succeeded' && d.build.status !== 'failed' && d.build.status !== 'cancelled') return;
      setLast((cur: BuildStatus | null) => (cur && cur.build_id > d.build.id ? cur : statusOf(d.build)));
      setPending((p) => (p === d.build.id ? null : p));
    });
  }, [rt, siteId]);
  async function check() {
    try {
      await props.flush();
      const b = await browserApi().call('compileSite', { path: { siteId }, body: { kind: 'preview', wait: false } });
      if (b.status === 'queued' || b.status === 'running') setPending(b.id);
      else setLast(statusOf(b)); // cached or finished synchronously
    } catch (e) {
      setPending(null);
      props.onError(errorMessage(e));
    }
  }
  const label = pending
    ? 'Checking on server…'
    : !last
      ? 'Check on server'
      : last.status === 'succeeded'
        ? `Server: ok${last.warning_count ? ` · ${last.warning_count} warning(s)` : ''}`
        : `Server: ${last.error_count} error(s)`;
  return (
    <button
      type="button"
      className={s.serverCheck}
      onClick={check}
      disabled={!!pending}
      data-testid="server-check"
      data-status={pending ? 'running' : (last?.status ?? 'none')}
      data-build-id={last?.build_id ?? ''}
      data-live={rt ? 'true' : 'false'}
      title="Compile the saved project on the server"
    >
      {label}
    </button>
  );
}

export function StudioEditor({ siteId }: { siteId: string }): ReactNode {
  const [site, setSite] = useState<StudioSite | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [ready, setReady] = useState(false);
  const studio = useMemo(() => new Studio(), []);
  const state = useStudioState(studio);
  const [bridge, setBridge] = useState<LanguageBridge | null>(null);
  const [result, setResult] = useState<(PreviewResult & { version: number }) | null>(null);
  const [save, setSave] = useState<AutosaveState>({ status: 'idle', lastSavedAt: null, error: null, conflicts: [] });
  const autosaver = useRef<Autosaver | null>(null);
  const keeper = useRef<DraftKeeper | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [device, setDevice] = useState<Device>('phone');
  const [page, setPage] = useState<string | null>(null);
  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [sheet, setSheet] = useState<'versions' | 'publish' | 'settings' | 'manage' | null>(null);
  const [tools, setTools] = useState<PreviewTools>(DEFAULT_TOOLS);
  const router = useRouter();
  const [reveal, setReveal] = useState<{ offset: number; nonce: number } | null>(null);
  const [narrowPane, setNarrowPane] = useState<'edit' | 'preview'>('edit');
  const [interact, setInteract] = useState(false);
  const toast = useToast();
  const onError = useCallback((m: string) => toast({ message: m, tone: 'danger' }), [toast]);

  // ---- load
  const loadAssets = useCallback(async () => {
    try {
      const p = await browserApi().call('listSiteAssets', { path: { siteId }, query: { limit: 100 } });
      setAssets(
        p.items
          .filter((a) => (a as { path?: string | null }).path)
          .map((a) => ({ path: (a as { path: string }).path, id: a.id, url: `/v1/media/${a.id}/content`, kind: a.kind ?? 'image' })),
      );
    } catch {
      /* assets are optional */
    }
  }, [siteId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [st, files] = await Promise.all([browserApi().call('getStudioSite', { path: { siteId } }), loadFiles(siteId)]);
        if (cancelled) return;
        setSite(st);
        studio.load(files);
        const fresh = Object.fromEntries(files.map((f) => [f.path, f.content]));
        setDraft(recoverableDraft(localDrafts(), siteId, fresh));
        const entry = studio.getState().entry;
        const f = studio.file(entry);
        studio.setMode(f && simpleFields(f.ast).length ? 'simple' : 'visual');
        setReady(true);
        void loadAssets();
      } catch (e) {
        if (!cancelled) setLoadError(e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [siteId, studio, loadAssets]);

  // ---- services
  useEffect(() => {
    if (!ready) return;
    const b = new LanguageBridge();
    setBridge(b);
    const a = new Autosaver(studio, backendFor(siteId), { onChange: setSave });
    autosaver.current = a;
    const k = new DraftKeeper(studio, localDrafts(), siteId);
    keeper.current = k;
    return () => {
      a.dispose();
      k.dispose();
      b.dispose();
      autosaver.current = null;
    };
  }, [ready, siteId, studio]);

  usePreviewCompile(studio, bridge, setResult);

  const flush = useCallback(async () => {
    await autosaver.current?.flush();
  }, []);

  // ---- keyboard undo/redo outside text fields (CodeMirror handles its own)
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.closest('.cm-editor') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      e.preventDefault();
      if (e.shiftKey) studio.redo();
      else studio.undo();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [studio]);

  useEffect(() => {
    const on = (e: BeforeUnloadEvent) => {
      if (studio.isDirty()) {
        void autosaver.current?.flush();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', on);
    return () => window.removeEventListener('beforeunload', on);
  }, [studio]);

  const entry = state.entry;
  const mode = state.mode;
  const active = state.files[state.activePath] ? state.activePath : entry;
  const pages = state.files[entry] ? listPages(state.files[entry]!.ast) : [];
  const currentPage = page && pages.some((p) => p.id === page) ? page : (pages[0]?.id ?? null);

  // ---- preview ↔ source mapping
  const keyCache = useMemo(() => new Map<string, WirNode | undefined>(), [result]);
  const resolve = useCallback(
    (pageId: string, key: string) => {
      const wir = result?.wir;
      if (!wir) return undefined;
      const ck = `${pageId}|${key}`;
      if (!keyCache.has(ck)) keyCache.set(ck, resolveRenderKey(wir, pageId, key));
      return keyCache.get(ck);
    },
    [result, keyCache],
  );
  const selectedLoc = useMemo(() => {
    const sel = state.selection;
    if (!sel) return null;
    const f = state.files[sel.path];
    const n = f ? findNode(f.ast, sel.nodeId) : undefined;
    if (!f || !n || n.span.start < 0) return null;
    const p = new LineMap(f.source).position(n.span.start);
    return { file: sel.path, line: p.line, col: p.col };
  }, [state.selection, state.files]);
  const highlight = useCallback(
    (pageId: string, el: HTMLElement) => {
      if (!selectedLoc || !result?.wir) return false;
      const n = resolve(pageId, el.dataset.wvKey!);
      const loc = n && spanLocation(result.wir, n.span);
      return !!loc && loc.file === selectedLoc.file && loc.line === selectedLoc.line && loc.col === selectedLoc.col;
    },
    [selectedLoc, result, resolve],
  );
  const onPreviewSelect = useCallback(
    (pageId: string, key: string) => {
      const wir = result?.wir;
      if (!wir) return;
      // walk up the identity path until a node with a source span resolves
      let k = key;
      for (;;) {
        const n = resolve(pageId, k);
        const loc = n && spanLocation(wir, n.span);
        if (loc) {
          const f = studio.file(loc.file);
          const id = f && nodeAtPosition(f.ast, f.source, loc.line, loc.col);
          if (f && id !== undefined) {
            if (studio.getState().activePath !== loc.file) studio.setActivePath(loc.file);
            studio.select({ path: loc.file, nodeId: id });
            return;
          }
        }
        const cut = Math.max(k.lastIndexOf('/'), k.lastIndexOf('.'));
        if (cut <= 0) return;
        k = k.slice(0, cut);
      }
    },
    [result, resolve, studio],
  );
  // selecting a node of another page moves the preview there
  useEffect(() => {
    const sel = state.selection;
    if (!sel || sel.path !== entry) return;
    const pg = pageOf(state.files[entry]!.ast, sel.nodeId);
    if (pg && pg.name.name !== currentPage) setPage(pg.name.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.selection]);

  const jumpTo = useCallback(
    (d: Diagnostic) => {
      const path = d.file && studio.file(d.file) ? d.file : entry;
      const f = studio.file(path);
      if (!f) return;
      studio.setActivePath(path);
      studio.setMode('code');
      setReveal({ offset: diagnosticOffset(f.source, d), nonce: Date.now() });
    },
    [studio, entry],
  );

  async function onUpload(file: File): Promise<ProjectAsset | null> {
    const safe = file.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+/, '') || 'image.png';
    const path = `images/${safe}`;
    try {
      const a = await uploadMedia(browserApi(), { file, purpose: 'site', site_id: siteId, path });
      await loadAssets();
      toast({ message: `Uploaded ${path}`, tone: 'success' });
      return { path, id: a.id, url: `/v1/media/${a.id}/content`, kind: a.kind ?? 'image' };
    } catch (e) {
      onError(errorMessage(e));
      return null;
    }
  }

  /**
   * Rename a project file on the server (renameSiteFile keeps its history and revision), then mirror it in the
   * editor: one undoable transaction, both paths marked saved so autosave has nothing to redo.
   */
  async function renameActive(from: string) {
    const to = window.prompt(`Rename ${from} to`, from)?.trim();
    if (!to || to === from) return;
    if (!isValidFilePath(to)) return onError('Use a .wview, .wcomp, .wdesign or .wtemplate path');
    if (studio.file(to)) return onError(`${to} already exists`);
    try {
      await autosaver.current?.flush();
      const source = studio.file(from)?.source ?? '';
      const meta = await browserApi().call('renameSiteFile', { path: { siteId }, body: { from, to } });
      studio.renameFile(from, to);
      studio.markDeleted(from);
      studio.markSaved(meta.path, meta.revision, source);
      toast({ message: `Renamed to ${meta.path}`, tone: 'success' });
    } catch (e) {
      onError(errorMessage(e));
    }
  }

  async function onRestored(number: number) {
    const files = await loadFiles(siteId);
    const cur = studio.sources();
    const patch: { path: string; content: string | null }[] = files.map((f) => ({ path: f.path, content: f.content }));
    for (const p of Object.keys(cur)) if (!files.some((f) => f.path === p)) patch.push({ path: p, content: null });
    studio.applyPatch(patch, `Restore version ${number}`, 'system');
    for (const f of files) studio.markSaved(f.path, f.revision, f.content);
    for (const p of Object.keys(state.saved)) if (!files.some((f) => f.path === p)) studio.markDeleted(p);
    toast({ message: `Restored version ${number}`, tone: 'success' });
  }

  const [paneRef, pane] = useBoxSize();
  if (loadError || !ready || !site) {
    return (
      <div className={s.loading}>
        <QueryState loading={!loadError} error={loadError} feature="Studio">
          {null}
        </QueryState>
      </div>
    );
  }

  const diagnostics = result?.diagnostics ?? [];
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warnCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const saveLabel =
    save.status === 'saving' ? 'Saving…' : save.status === 'pending' ? 'Unsaved changes' : save.status === 'conflict' ? 'Conflict' : save.status === 'error' ? 'Save failed' : state.dirty.length ? 'Unsaved changes' : 'All changes saved';
  const assetUrls = Object.fromEntries(assets.map((a) => [a.path, a.url]));

  const preview = (selectable: boolean, max?: { w: number; h: number }, withTools = false) => (
    <Preview
      {...(withTools ? { toolState: tools } : {})}
      result={result}
      siteId={siteId}
      ownerId={site.owner_id}
      device={device}
      selectMode={selectable && !interact}
      onSelect={onPreviewSelect}
      highlight={mode === 'visual' ? highlight : undefined}
      highlightVersion={`${selectedLoc?.line}:${selectedLoc?.col}:${result?.version}`}
      page={currentPage}
      onPageChange={setPage}
      onDiagnostic={jumpTo}
      assetUrls={assetUrls}
      maxWidth={max?.w}
      maxHeight={max?.h}
    />
  );

  const previewPane = (
    <div className={s.previewPane} ref={paneRef} data-pane="preview">
      <div className={s.previewBar}>
        <SegmentedControl label="Device" options={(Object.keys(DEVICES) as Device[]).map((d) => ({ value: d, label: DEVICES[d].label }))} value={device} onChange={setDevice} />
        <label className={s.pageSelect}>
          <span className="sr-only">Page</span>
          <select value={currentPage ?? ''} onChange={(e) => setPage(e.target.value)} data-testid="preview-page">
            {pages.map((p, i) => (
              <option key={p.id} value={p.id}>
                {i + 1}. {p.title}
              </option>
            ))}
          </select>
        </label>
        {mode === 'visual' && (
          <label className={s.fieldInline}>
            <input type="checkbox" checked={interact} onChange={(e) => setInteract(e.target.checked)} /> Interact
          </label>
        )}
        <span className={s.compileStatus} data-testid="compile-status" data-errors={errorCount}>
          {result ? (errorCount ? <Badge tone="danger">{errorCount} error{errorCount > 1 ? 's' : ''}</Badge> : <Badge tone="success">Compiled</Badge>) : 'Compiling…'}
          {warnCount > 0 && <Badge tone="warning">{warnCount} warning{warnCount > 1 ? 's' : ''}</Badge>}
        </span>
      </div>
      <PreviewToolbar tools={tools} onChange={setTools} />
      {preview(mode === 'visual', { w: Math.max(200, pane.w - 48), h: Math.max(300, pane.h - 150) }, true)}
    </div>
  );

  let left: ReactNode = null;
  let right: ReactNode = null;
  let center: ReactNode = previewPane;
  if (mode === 'simple') left = <div className={s.sidebar}><div className={s.panelBody}><SimplePanel studio={studio} state={state} path={entry} onError={onError} /></div></div>;
  if (mode === 'visual') {
    const vp = { studio, state, path: entry, page: currentPage, onPage: setPage, onError, assets, onUpload };
    left = <VisualSidebar {...vp} />;
    right = <Inspector {...vp} />;
  }
  if (mode === 'ai') left = <div className={s.sidebar}><AiPanel studio={studio} siteId={siteId} page={currentPage} onError={onError} onApplied={() => toast({ message: 'Applied — autosave will store it; review in Code or Visual Mode', tone: 'success' })} /></div>;
  if (mode === 'code') {
    const file = state.files[active];
    center = (
      <div className={s.codePane} data-pane="code">
        <div className={s.fileBar}>
        {/* Only tabs inside the tablist (axe aria-required-children); arrows move between files (APG tabs pattern). */}
        <div
          role="tablist"
          aria-label="Files"
          className={s.fileTabs}
          onKeyDown={(e) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
            const i = state.paths.indexOf(active);
            const n = e.key === 'Home' ? 0 : e.key === 'End' ? state.paths.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + state.paths.length) % state.paths.length;
            e.preventDefault();
            const next = state.paths[n];
            if (!next) return;
            // React clears the synthetic event's currentTarget after dispatch: keep the list for the frame callback.
            const list = e.currentTarget;
            studio.setActivePath(next);
            requestAnimationFrame(() => list.querySelector<HTMLElement>(`[data-file-tab="${CSS.escape(next)}"]`)?.focus());
          }}
        >
          {state.paths.map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              id={`file-tab-${p}`}
              data-file-tab={p}
              aria-selected={p === active}
              aria-controls="studio-code-panel"
              tabIndex={p === active ? 0 : -1}
              className={s.fileTab}
              onClick={() => studio.setActivePath(p)}
            >
              {p}
              {state.dirty.includes(p) ? <span aria-label=", unsaved"> •</span> : null}
            </button>
          ))}
        </div>
          <button
            type="button"
            className={s.fileTab}
            aria-label="New file"
            onClick={() => {
              const name = window.prompt('New file (e.g. cards.wcomp, brand.wdesign)');
              if (!name) return;
              if (!isValidFilePath(name)) return onError('Use a .wview, .wcomp, .wdesign or .wtemplate path');
              try {
                studio.createFile(name, name.endsWith('.wdesign') ? 'webster 1.0\n\ndesign Brand extends base {\n}\n' : 'webster 1.0\n');
              } catch (e) {
                onError((e as Error).message);
              }
            }}
          >
            +
          </button>
          {active !== entry && (
            <button type="button" className={s.fileTab} aria-label={`Rename ${active}`} data-testid="rename-file" onClick={() => void renameActive(active)}>
              <span aria-hidden="true">✎</span>
            </button>
          )}
          {active !== entry && (
            <button type="button" className={s.fileTab} aria-label={`Delete ${active}`} onClick={() => window.confirm(`Delete ${active}?`) && studio.deleteFile(active)}>
              <span aria-hidden="true">🗑</span>
            </button>
          )}
        </div>
        <div role="tabpanel" id="studio-code-panel" aria-labelledby={`file-tab-${active}`} className={s.codePanel}>
        {file && bridge && (
          <Suspense fallback={<div className={s.loading} role="status">Loading the code editor…</div>}>
          <CodeEditor
            key={active}
            studio={studio}
            bridge={bridge}
            path={active}
            source={file.source}
            diagnostics={diagnostics}
            reveal={reveal}
            onStatus={(m) => toast({ message: m, tone: 'neutral' })}
            onCursor={(off) => studio.selectAt(active, off)}
            onNavigate={(p, off) => {
              if (studio.file(p)) {
                studio.setActivePath(p);
                setReveal({ offset: off, nonce: Date.now() });
              } else toast({ message: `Defined in ${p} (library)`, tone: 'neutral' });
            }}
          />
          </Suspense>
        )}
        </div>
        <ul className={s.problems} aria-label="Problems" data-testid="problems">
          {diagnostics.slice(0, 50).map((d, i) => (
            <li key={i} data-severity={d.severity}>
              <button type="button" onClick={() => jumpTo(d)}>
                <code>{d.code}</code> {d.file}:{d.range.start.line}:{d.range.start.col} {d.message}
              </button>
            </li>
          ))}
          {diagnostics.length === 0 && result && <li className={s.muted}>No problems</li>}
        </ul>
      </div>
    );
    right = <div className={s.codePreview}>{previewPane}</div>;
  }

  return (
    <div className={s.editor} data-mode={mode} data-narrow-pane={narrowPane}>
      <header className={s.topbar}>
        <Link href="/studio" className={s.back} aria-label="Back to Studio">
          ←
        </Link>
        <h1 className={s.siteTitle} title={site.title}>
          {site.title}
        </h1>
        <Badge tone={site.state === 'published' ? 'success' : 'neutral'}>{site.state}</Badge>
        <div className={s.modeSwitch}>
          <SegmentedControl label="Editor mode" options={MODES} value={mode} onChange={(m) => studio.setMode(m)} />
        </div>
        <div className={s.toolbar}>
          <IconButton icon="back" label={state.undoLabel ? `Undo ${state.undoLabel}` : 'Undo'} disabled={!state.canUndo} onClick={() => studio.undo()} data-testid="undo" />
          <IconButton icon="forward" label={state.redoLabel ? `Redo ${state.redoLabel}` : 'Redo'} disabled={!state.canRedo} onClick={() => studio.redo()} data-testid="redo" />
          <span className={s.saveStatus} data-testid="save-status" data-status={save.status} data-dirty={state.dirty.length}>
            {saveLabel}
          </span>
          <ServerCheck siteId={site.id} initial={site.last_build ?? null} flush={() => autosaver.current?.flush() ?? Promise.resolve()} onError={onError} />
          <Button size="sm" onClick={() => setSheet('versions')} data-testid="open-versions">
            Versions
          </Button>
          <Button size="sm" onClick={() => setSheet('manage')} data-testid="open-manage">
            Manage
          </Button>
          <Button size="sm" onClick={() => setSheet('settings')} data-testid="open-settings">
            Settings
          </Button>
          <Button size="sm" variant="primary" onClick={() => setSheet('publish')} data-testid="open-publish">
            Publish
          </Button>
        </div>
      </header>
      {draft && (
        <div className={s.banner} role="status" data-testid="draft-banner">
          Unsaved changes from {new Date(draft.savedAt).toLocaleString()} were found on this device.
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              applyDraft(studio, draft);
              setDraft(null);
            }}
          >
            Recover
          </Button>
          <Button
            size="sm"
            onClick={() => {
              keeper.current?.discard();
              setDraft(null);
            }}
          >
            Discard
          </Button>
        </div>
      )}
      {save.conflicts.map((c) => (
        <div key={c.path} className={s.banner} role="alert" data-testid="conflict-banner">
          {c.path} was changed elsewhere (revision {c.serverRevision ?? 'deleted'}).
          <Button size="sm" variant="primary" onClick={() => autosaver.current?.resolve(c.path, 'mine')}>
            Keep mine
          </Button>
          <Button size="sm" onClick={() => autosaver.current?.resolve(c.path, 'theirs')}>
            Use theirs
          </Button>
        </div>
      ))}
      <div className={s.narrowToggle}>
        <SegmentedControl label="Pane" options={[{ value: 'edit', label: 'Edit' }, { value: 'preview', label: 'Preview' }]} value={narrowPane} onChange={setNarrowPane} />
      </div>
      <main className={s.workspace} data-has-left={left ? '' : undefined} data-has-right={right ? '' : undefined}>
        {left && <div className={s.leftCol} data-pane="edit">{left}</div>}
        <div className={s.centerCol} data-pane={mode === 'code' ? 'edit' : 'preview'}>
          {center}
        </div>
        {right && <div className={s.rightCol} data-pane={mode === 'code' ? 'preview' : 'edit'}>{right}</div>}
      </main>
      <VersionsSheet open={sheet === 'versions'} onClose={() => setSheet(null)} studio={studio} siteId={siteId} flush={flush} onRestored={onRestored} onError={onError} />
      <SettingsSheet
        open={sheet === 'settings'}
        onClose={() => setSheet(null)}
        site={site}
        studio={studio}
        entry={entry}
        onSaved={setSite}
        onDeleted={() => {
          keeper.current?.discard();
          toast({ message: `Deleted “${site.title}” — restore it from Recently deleted within 30 days`, tone: 'success' });
          router.push('/studio');
        }}
      />
      <ManageSheet open={sheet === 'manage'} onClose={() => setSheet(null)} siteId={siteId} onError={onError} />
      <PublishDialog
        open={sheet === 'publish'}
        onClose={() => setSheet(null)}
        site={site}
        local={result}
        flush={flush}
        preview={sheet === 'publish' ? preview(false, { w: 220, h: 400 }) : null}
        onPublished={() =>
          browserApi()
            .call('getStudioSite', { path: { siteId } })
            .then(setSite)
            .catch(() => undefined)
        }
      />
    </div>
  );
}
