'use client';
/**
 * Visual Mode panels: pages (add / rename / reorder / delete), the element tree (select, drag to move), the
 * component palette (categories + search, drag or click to insert), the property inspector generated from the
 * component prop specs, and the design picker. Every action is an AST edit on the shared Studio state.
 */
import { useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { resolveTheme } from '@webster/design';
import {
  categoryLabel,
  clearProp,
  currentTheme,
  deleteNode,
  deletePage,
  addPage,
  inspectElement,
  insertComponent,
  listPages,
  moveElement,
  movePage,
  nudgeElement,
  outline,
  palette,
  setDesign,
  setElementText,
  setEventHandler,
  setPageTitle,
  setProp,
  themeChoices,
  wrapElement,
  type OutlineNode,
  type PropField,
  type Studio,
  type StudioState,
} from '@webster/studio-core';
import type { EditResult, NodeId } from '@webster/wview-lang';
import { Button, Input } from '@/ui';
import s from './studio.module.css';

export interface ProjectAsset {
  path: string;
  id: string;
  url: string;
  kind: string;
}

export interface VisualPanelProps {
  studio: Studio;
  state: StudioState;
  path: string;
  page: string | null;
  onPage: (pageId: string) => void;
  onError: (msg: string) => void;
  assets: ProjectAsset[];
  onUpload: (file: File) => Promise<ProjectAsset | null>;
}

type Tab = 'pages' | 'layers' | 'insert' | 'design';

function report(r: EditResult, onError: (m: string) => void): boolean {
  if (!r.ok) onError(r.error ?? r.diagnostics[0]?.message ?? 'The edit could not be applied');
  return r.ok;
}

/** Find the outline node and its parent/index. */
function locate(nodes: readonly OutlineNode[], id: NodeId, parent: OutlineNode | null = null): { node: OutlineNode; parent: OutlineNode | null; index: number } | null {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.nodeId === id) return { node: n, parent, index: i };
    const c = locate(n.children, id, n);
    if (c) return c;
  }
  return null;
}

export function VisualSidebar(props: VisualPanelProps): ReactNode {
  const [tab, setTab] = useState<Tab>('layers');
  const file = props.state.files[props.path];
  if (!file) return null;
  return (
    <div className={s.sidebar}>
      <div role="tablist" aria-label="Visual panels" className={s.tabs}>
        {(['pages', 'layers', 'insert', 'design'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={s.tab} onClick={() => setTab(t)} data-testid={`visual-tab-${t}`}>
            {t === 'pages' ? 'Pages' : t === 'layers' ? 'Layers' : t === 'insert' ? 'Insert' : 'Design'}
          </button>
        ))}
      </div>
      <div className={s.panelBody}>
        {tab === 'pages' && <PagesPanel {...props} />}
        {tab === 'layers' && <LayersPanel {...props} />}
        {tab === 'insert' && <InsertPanel {...props} />}
        {tab === 'design' && <DesignPanel {...props} />}
      </div>
    </div>
  );
}

function PagesPanel({ studio, state, path, page, onPage, onError }: VisualPanelProps): ReactNode {
  const pages = listPages(state.files[path]!.ast);
  const [title, setTitle] = useState('');
  return (
    <div className={s.stack}>
      <ol className={s.pageList} aria-label="Pages">
        {pages.map((p, i) => (
          <li key={p.nodeId} className={s.pageRow} data-active={page === p.id || undefined}>
            <button type="button" className={s.pageName} onClick={() => onPage(p.id)} aria-current={page === p.id ? 'page' : undefined}>
              <span className={s.muted}>{i + 1}</span> {p.title} {p.hidden && <span className={s.muted}>(hidden)</span>}
            </button>
            <button type="button" className={s.iconBtn} aria-label={`Rename ${p.title}`} onClick={() => {
              const t = window.prompt('Page title', p.title);
              if (t !== null) report(setPageTitle(studio, path, p.nodeId, t), onError);
            }}>✎</button>
            <button type="button" className={s.iconBtn} aria-label={`Move ${p.title} up`} disabled={i === 0} onClick={() => report(movePage(studio, path, p.nodeId, i - 1), onError)}>↑</button>
            <button type="button" className={s.iconBtn} aria-label={`Move ${p.title} down`} disabled={i === pages.length - 1} onClick={() => report(movePage(studio, path, p.nodeId, i + 1), onError)}>↓</button>
            <button type="button" className={s.iconBtn} aria-label={`Delete ${p.title}`} disabled={pages.length <= 1} onClick={() => {
              if (window.confirm(`Delete the page “${p.title}”? You can undo this.`)) report(deletePage(studio, path, p.nodeId), onError);
            }}>✕</button>
          </li>
        ))}
      </ol>
      <form
        className={s.row}
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          if (report(addPage(studio, path, title.trim()), onError)) {
            const np = listPages(studio.file(path)!.ast).at(-1);
            if (np) onPage(np.id);
            setTitle('');
          }
        }}
      >
        <Input label="New page" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Page title" />
        <Button type="submit" disabled={!title.trim()}>Add page</Button>
      </form>
    </div>
  );
}

function LayersPanel({ studio, state, path, onError }: VisualPanelProps): ReactNode {
  const file = state.files[path]!;
  const tree = useMemo(() => outline(file.ast), [file.ast]);
  const sel = state.selection?.path === path ? state.selection.nodeId : null;
  const [drag, setDrag] = useState<NodeId | null>(null);
  const onDrop = (target: OutlineNode) => (e: DragEvent) => {
    e.preventDefault();
    const comp = e.dataTransfer.getData('application/x-webster-component');
    if (comp) {
      report(insertComponent(studio, path, target.nodeId, 1e9, comp), onError);
    } else if (drag !== null && drag !== target.nodeId) {
      report(moveElement(studio, path, drag, target.nodeId, 1e9), onError);
    }
    setDrag(null);
  };
  const render = (n: OutlineNode, depth: number): ReactNode => (
    <li key={n.nodeId}>
      <div
        className={s.treeRow}
        style={{ paddingInlineStart: 8 + depth * 14 }}
        data-selected={sel === n.nodeId || undefined}
        draggable={n.kind === 'element'}
        onDragStart={(e) => {
          setDrag(n.nodeId);
          e.dataTransfer.setData('text/plain', String(n.nodeId));
        }}
        onDragOver={(e) => n.container && e.preventDefault()}
        onDrop={n.container ? onDrop(n) : undefined}
      >
        <button type="button" className={s.treeLabel} onClick={() => studio.select({ path, nodeId: n.nodeId })} data-testid={`layer-${n.label}`}>
          <span className={n.kind === 'page' ? s.treePage : n.custom ? s.treeCustom : undefined}>{n.label}</span>
          {n.detail && <span className={s.muted}> {n.detail}</span>}
        </button>
      </div>
      {n.children.length > 0 && <ul className={s.tree}>{n.children.map((c) => render(c, depth + 1))}</ul>}
    </li>
  );
  return (
    <div>
      <ul className={s.tree} aria-label="Element tree">
        {tree.map((n) => render(n, 0))}
      </ul>
      <p className={s.hint}>Drag elements onto a container to move them; drag components from Insert to add them.</p>
    </div>
  );
}

function InsertPanel({ studio, state, path, onError, assets }: VisualPanelProps): ReactNode {
  const [q, setQ] = useState('');
  const groups = useMemo(() => palette(q), [q]);
  const file = state.files[path]!;
  const tree = outline(file.ast);
  const sel = state.selection?.path === path ? locate(tree, state.selection.nodeId) : null;
  // insert into the selected container, else after the selected element, else into the first page's first section
  const target = (): { parent: NodeId; index: number } | null => {
    if (sel?.node.container) return { parent: sel.node.nodeId, index: 1e9 };
    if (sel?.parent) return { parent: sel.parent.nodeId, index: sel.index + 1 };
    const first = tree[0];
    if (!first) return null;
    const section = first.children.find((c) => c.container);
    return section ? { parent: section.nodeId, index: 1e9 } : { parent: first.nodeId, index: 1e9 };
  };
  return (
    <div className={s.stack}>
      <Input label="Search components" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Button, Image, Card…" />
      {groups.map((g) => (
        <section key={g.category}>
          <h3 className={s.groupTitle}>{categoryLabel(g.category)}</h3>
          <div className={s.palette}>
            {g.items.map((it) => (
              <button
                key={it.name}
                type="button"
                className={s.paletteItem}
                title={it.summary}
                draggable
                data-testid={`palette-${it.name}`}
                onDragStart={(e) => e.dataTransfer.setData('application/x-webster-component', it.name)}
                onClick={() => {
                  const t = target();
                  if (!t) return onError('Select where to insert');
                  let assetPath: string | undefined;
                  if (it.needsAsset) {
                    const fitting = assets.filter((a) => a.kind === it.needsAsset);
                    if (!fitting.length) return onError(`Upload a${it.needsAsset === 'image' ? 'n image' : ` ${it.needsAsset}`} first (Design → Assets)`);
                    assetPath = fitting[0]!.path;
                  }
                  report(insertComponent(studio, path, t.parent, t.index, it.name, assetPath ? { assetPath } : {}), onError);
                }}
              >
                {it.name}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function DesignPanel({ studio, state, path, onError, assets, onUpload }: VisualPanelProps): ReactNode {
  const current = currentTheme(state.files[path]!.ast);
  const [busy, setBusy] = useState(false);
  return (
    <div className={s.stack}>
      <h3 className={s.groupTitle}>Theme</h3>
      <div className={s.themes}>
        {themeChoices().map((t) => {
          let primary = '#888';
          let surface = '#fff';
          try {
            const tok = resolveTheme(t.id).wir.tokens as Record<string, { hex?: string }>;
            primary = tok['color.primary']?.hex ?? primary;
            surface = tok['color.surface']?.hex ?? surface;
          } catch {
            /* keep defaults */
          }
          return (
            <button key={t.id} type="button" className={s.theme} aria-pressed={current === t.id} data-testid={`theme-${t.id}`} onClick={() => report(setDesign(studio, path, t.id), onError)} title={t.description}>
              <span className={s.swatch} style={{ background: `linear-gradient(135deg, ${surface.slice(0, 7)} 50%, ${primary.slice(0, 7)} 50%)` }} />
              {t.title}
            </button>
          );
        })}
      </div>
      <h3 className={s.groupTitle}>Assets</h3>
      <ul className={s.assetList}>
        {assets.map((a) => (
          <li key={a.id}>
            <code>{a.path}</code> <span className={s.muted}>{a.kind}</span>
          </li>
        ))}
        {assets.length === 0 && <li className={s.muted}>No uploaded assets yet.</li>}
      </ul>
      <label className={s.upload}>
        <span>{busy ? 'Uploading…' : 'Upload image'}</span>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          disabled={busy}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            setBusy(true);
            await onUpload(f);
            setBusy(false);
            e.target.value = '';
          }}
        />
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------------------------------------------

const TOKENS: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {};
  try {
    for (const k of Object.keys(resolveTheme('sunset').wir.tokens)) {
      const [cat, name] = k.split('.');
      if (!cat || !name) continue;
      (out[cat] ??= []).push(name);
    }
  } catch {
    /* no tokens */
  }
  return out;
})();

function FieldEditor({ f, onSet, onClear, assets }: { f: PropField; onSet: (v: string | number | boolean) => void; onClear: () => void; assets: ProjectAsset[] }): ReactNode {
  const [draft, setDraft] = useState<string>(f.value !== undefined ? String(f.value) : '');
  const id = `prop-${f.name}`;
  const commit = () => {
    if (draft === (f.value !== undefined ? String(f.value) : '')) return;
    if (draft === '' && !f.required) onClear();
    else onSet(f.editor === 'number' ? Number(draft) : draft);
  };
  if (f.complex || f.bound) {
    return (
      <div className={s.field}>
        <label htmlFor={id}>{f.name}</label>
        <code className={s.exprValue} id={id} title="Edit this expression in Code Mode">{f.source}</code>
      </div>
    );
  }
  const tokens = f.token ? (TOKENS[f.token] ?? []).map((n) => `$${f.token}.${n}`) : [];
  const label = (
    <label htmlFor={id} title={f.description}>
      {f.name}
      {f.required && ' *'} <span className={s.muted}>{f.type}</span>
    </label>
  );
  switch (f.editor) {
    case 'bool':
      return (
        <div className={s.fieldInline}>
          <input id={id} type="checkbox" checked={f.value === true || (f.value === undefined && f.default === 'true')} onChange={(e) => onSet(e.target.checked)} />
          {label}
        </div>
      );
    case 'enum':
      return (
        <div className={s.field}>
          {label}
          <select id={id} value={f.value !== undefined ? String(f.value) : ''} onChange={(e) => (e.target.value ? onSet(e.target.value) : onClear())}>
            <option value="">{f.default ? `default (${f.default})` : '—'}</option>
            {(f.options ?? []).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </div>
      );
    case 'image':
      return (
        <div className={s.field}>
          {label}
          <select id={id} value={typeof f.value === 'string' ? (/asset\("(.*)"\)/.exec(f.value)?.[1] ?? '') : ''} onChange={(e) => e.target.value && onSet(e.target.value)}>
            <option value="">{assets.length ? 'Choose an asset' : 'Upload an image in Design → Assets'}</option>
            {assets.map((a) => (
              <option key={a.id} value={a.path}>
                {a.path}
              </option>
            ))}
          </select>
        </div>
      );
    case 'color':
    case 'length':
      return (
        <div className={s.field}>
          {label}
          <div className={s.row}>
            {f.editor === 'color' && <input type="color" aria-label={`${f.name} colour`} value={/^#[0-9A-F]{6}/i.test(draft) ? draft.slice(0, 7) : '#000000'} onChange={(e) => onSet(e.target.value)} />}
            <input id={id} value={draft} placeholder={f.default ?? (f.editor === 'color' ? '#RRGGBB or $color.…' : '16px or $space.md')} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
            {tokens.length > 0 && (
              <select aria-label={`${f.name} token`} value={tokens.includes(draft) ? draft : ''} onChange={(e) => e.target.value && onSet(e.target.value)}>
                <option value="">token…</option>
                {tokens.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      );
    default:
      return (
        <div className={s.field}>
          {label}
          <input
            id={id}
            type={f.editor === 'number' ? 'number' : 'text'}
            value={draft}
            min={f.range?.[0]}
            max={f.range?.[1]}
            placeholder={f.default ?? ''}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
            data-testid={`prop-${f.name}`}
          />
        </div>
      );
  }
}

export function Inspector({ studio, state, path, onError, assets }: VisualPanelProps): ReactNode {
  const file = state.files[path];
  const sel = state.selection?.path === path ? state.selection.nodeId : null;
  const insp = file && sel !== null ? inspectElement(file.ast, sel) : undefined;
  const tree = file ? outline(file.ast) : [];
  const loc = sel !== null ? locate(tree, sel) : null;
  const [textDraft, setTextDraft] = useState<{ id: NodeId | null; v: string }>({ id: null, v: '' });
  if (!file) return null;
  if (!insp) {
    return (
      <div className={s.inspector} data-testid="inspector">
        <h2 className={s.inspectorTitle}>Inspector</h2>
        <p className={s.muted}>{loc ? `${loc.node.label} — select an element to edit its properties.` : 'Click an element in the preview or in Layers.'}</p>
      </div>
    );
  }
  const text = textDraft.id === insp.nodeId ? textDraft.v : (insp.text ?? '');
  return (
    <div className={s.inspector} data-testid="inspector" key={insp.nodeId}>
      <h2 className={s.inspectorTitle}>
        {insp.component} {!insp.spec && <span className={s.muted}>(component)</span>}
      </h2>
      {insp.spec && <p className={s.muted}>{insp.spec.summary}</p>}
      <div className={s.actionsRow}>
        <button type="button" onClick={() => loc?.parent && report(nudgeElement(studio, path, loc.parent.nodeId, insp.nodeId, loc.index, -1), onError)} disabled={!loc?.parent || loc.index === 0}>
          Move up
        </button>
        <button type="button" onClick={() => loc?.parent && report(nudgeElement(studio, path, loc.parent.nodeId, insp.nodeId, loc.index, 1), onError)} disabled={!loc?.parent || loc.index >= loc.parent.children.length - 1}>
          Move down
        </button>
        <button type="button" onClick={() => report(wrapElement(studio, path, insp.nodeId, 'Card'), onError)}>Wrap in Card</button>
        <button type="button" onClick={() => report(wrapElement(studio, path, insp.nodeId, 'Stack(gap: $space.md)'), onError)}>Wrap in Stack</button>
        <button type="button" className={s.danger} onClick={() => report(deleteNode(studio, path, insp.nodeId), onError)}>
          Delete
        </button>
      </div>
      {insp.acceptsText && insp.text !== null && (
        <div className={s.field}>
          <label htmlFor="prop-text">Text</label>
          <textarea
            id="prop-text"
            data-testid="prop-text"
            value={text}
            rows={3}
            onChange={(e) => setTextDraft({ id: insp.nodeId, v: e.target.value })}
            onBlur={() => {
              if (text !== (insp.text ?? '')) report(setElementText(studio, path, insp.nodeId, text), onError);
              setTextDraft({ id: null, v: '' });
            }}
          />
        </div>
      )}
      <h3 className={s.groupTitle}>Properties</h3>
      {insp.fields.map((f) => (
        <FieldEditor
          key={`${insp.nodeId}:${f.name}:${f.source ?? ''}`}
          f={f}
          assets={assets}
          onSet={(v) => report(setProp(studio, path, insp.nodeId, f.name, f.editor, v), onError)}
          onClear={() => report(clearProp(studio, path, insp.nodeId, f.name), onError)}
        />
      ))}
      {insp.events.length > 0 && <h3 className={s.groupTitle}>Events</h3>}
      {insp.events.map((ev) => (
        <div className={s.field} key={`${insp.nodeId}:${ev.name}:${ev.handler ?? ''}`}>
          <label htmlFor={`ev-${ev.name}`}>on {ev.name}</label>
          <input
            id={`ev-${ev.name}`}
            defaultValue={ev.handler ?? ''}
            placeholder="e.g. navigate about · toggle liked · share site"
            onBlur={(e) => {
              if (e.target.value !== (ev.handler ?? '')) report(setEventHandler(studio, path, insp.nodeId, ev.name, e.target.value), onError);
            }}
          />
        </div>
      ))}
    </div>
  );
}
