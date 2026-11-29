/**
 * Node dispatch: RenderNode → React element, memoised by node identity (R-4.13), with error boundaries (R-9.4,
 * WR4005) and unknown-type placeholders (R-10.3, WR4002).
 */
import { Component, memo, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import type { RenderNode } from '@webster/wir';
import { iconDef, t } from '@webster/runtime';
import type { WebRenderCtx } from './context.js';
import { WEB_COMPONENTS } from './registry.js';
import type { ParentDir } from './styles.js';

export interface NodeProps {
  readonly node: RenderNode;
  readonly ctx: WebRenderCtx;
  readonly path: string;
  readonly parentDir: ParentDir;
  /** Position among the page's top-level children (Section insets, design.md D-10.6). */
  readonly top?: { index: number; count: number };
  /** Sole container child of a fill-viewport Section: grows to the section height (runtime sectionGrowChild). */
  readonly grow?: boolean;
}

export type WebComponent = ComponentType<NodeProps>;

export function childPath(path: string, key: string): string {
  return path ? `${path}/${key}` : key;
}

function NodeViewImpl(props: NodeProps): ReactNode {
  const { node, ctx, path } = props;
  if (node.type === '#text') return typeof node.props.value === 'string' ? node.props.value : '';
  const C = WEB_COMPONENTS[node.type];
  if (!C) {
    ctx.report('WR4002', path, node.type);
    return <div className="wv-boundary" data-wv-unknown="" style={{ minHeight: 24 }} aria-hidden="true" />;
  }
  return <C {...props} />;
}

/** Memoised node view: an unchanged RenderNode object (structural sharing) skips the whole subtree. */
export const NodeView = memo(NodeViewImpl, (a, b) => a.node === b.node && a.ctx === b.ctx && a.path === b.path && a.parentDir === b.parentDir && a.top?.index === b.top?.index && a.top?.count === b.top?.count && a.grow === b.grow);

/** Render the children of `node` (optionally only those filling `slot`, or only default-slot content). */
export function renderChildren(node: RenderNode, ctx: WebRenderCtx, path: string, parentDir: ParentDir, slot?: string | null): ReactNode[] {
  const out: ReactNode[] = [];
  for (const c of node.children) {
    if (slot === null && c.slot !== undefined) continue;
    if (typeof slot === 'string' && c.slot !== slot) continue;
    out.push(<NodeView key={c.key} node={c} ctx={ctx} path={childPath(path, c.key)} parentDir={parentDir} />);
  }
  return out;
}

/** Concatenated `#text` children (labels inside buttons, badges …). */
export function childText(node: RenderNode): string {
  let s = '';
  for (const c of node.children) if (c.type === '#text' && typeof c.props.value === 'string') s += c.props.value;
  return s;
}

interface BoundaryProps {
  ctx: WebRenderCtx;
  path: string;
  minHeight?: number;
  children: ReactNode;
}

/** Renderer error boundary: a failing subtree shows the service placeholder (R-9.4, WR4005). */
export class NodeBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    this.props.ctx.report('WR4005', this.props.path, error?.message ?? 'render error');
  }
  override render(): ReactNode {
    if (this.state.failed) return <BoundaryPlaceholder ctx={this.props.ctx} minHeight={this.props.minHeight} />;
    return this.props.children;
  }
}

export function BoundaryPlaceholder({ ctx, minHeight }: { ctx: WebRenderCtx; minHeight?: number | undefined }): ReactNode {
  const label = t('partUnavailable', ctx.uiLang);
  return (
    <div className="wv-boundary" role="status" data-wv-boundary="" style={{ minHeight: minHeight ? `${minHeight}px` : '100cqh' }}>
      {label}
    </div>
  );
}

/** SVG icon from the shared icon set. */
export function Icon({ name, size = 20, color, label, ctx, path }: { name: string; size?: number; color?: string | undefined; label?: string | undefined; ctx?: WebRenderCtx; path?: string }): ReactNode {
  const { def, known } = iconDef(name);
  if (!known && ctx && path !== undefined) ctx.report('WR4003', path, `unknown icon ${name}`);
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const, focusable: 'false' as const };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={def.filled ? (color ?? 'currentColor') : 'none'}
      stroke={def.filled ? 'none' : (color ?? 'currentColor')}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flex: 'none' }}
      data-wv-icon={known ? name : 'placeholder'}
      {...a11y}
    >
      {def.paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}
