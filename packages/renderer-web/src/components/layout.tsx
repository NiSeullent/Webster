/** Layout components: Section, Box, Stack, Row, Grid, Layer, Spacer, Divider, Scroll, Card. */
import { useRef, type CSSProperties, type ReactNode } from 'react';
import { boxStyle, colorHex, dim, isAssetValue, isLengthValue, sectionGrowChild, textContent } from '@webster/runtime';
import { tapHandlers } from '../a11y.js';
import { useLongPress, useVisibility } from '../hooks.js';
import { NodeView, childPath, renderChildren, type NodeProps } from '../render.js';
import { boxCss, cssDim, type ParentDir } from '../styles.js';

/** Sole container child of a fill-viewport Section (runtime sectionGrowChild, ADR-0841): at least the section height. */
const GROW: CSSProperties = { flexGrow: 1, flexShrink: 0, flexBasis: 'auto' };

/**
 * Name of a tappable container (WCAG 2.5.3 label in name, A10 Q1 / ADR-0838): when it shows text, that text names
 * it and an authored `label` that does not start it becomes the description, so speech users can activate it by
 * what they see; without visible text the label is the name.
 */
function tapName(node: NodeProps['node']): { 'aria-label'?: string; 'aria-description'?: string } {
  const label = node.a11y?.label?.replace(/\s+/g, ' ').trim();
  if (!label) return {};
  const shown = textContent(node.children).replace(/\s+/g, ' ').trim();
  if (!shown) return { 'aria-label': label };
  return shown.toLowerCase().startsWith(label.toLowerCase()) ? {} : { 'aria-description': label };
}

function bgUrl(p: NodeProps): string | undefined {
  const bi = p.node.props.backgroundImage;
  return isAssetValue(bi) ? p.ctx.assetUrl(bi, { width: 1080, fit: 'cover', format: 'auto' }) : undefined;
}

export function Section(p: NodeProps): ReactNode {
  const { node, ctx, path, top } = p;
  const bs = boxStyle('Section', node.props, ctx.theme);
  const style = boxCss(bs, 'column', bgUrl(p));
  // design.md D-10.5/D-10.6: backgrounds extend under insets, content padding adds them.
  const fillViewport = node.props.fill === 'viewport';
  const first = top?.index === 0;
  const last = top !== undefined && top.index === top.count - 1;
  const add = (base: string | number | undefined, inset: number): string | undefined => (inset ? `calc(${typeof base === 'number' ? `${base}px` : (base ?? '0px')} + ${inset}px)` : (base as string | undefined));
  style.paddingLeft = add(style.paddingLeft as string, ctx.insets.left);
  style.paddingRight = add(style.paddingRight as string, ctx.insets.right);
  if (first || fillViewport) style.paddingTop = add(style.paddingTop as string, ctx.insets.top);
  if (last || fillViewport) style.paddingBottom = add(style.paddingBottom as string, ctx.insets.bottom);
  style.width = style.width ?? '100%';
  const ref = useRef<HTMLElement>(null);
  const hasAppear = !!(node.handlers.appear || node.handlers.disappear);
  const seen = useRef(false);
  useVisibility(ref, hasAppear && !ctx.inert, (visible) => {
    if (visible && !seen.current) {
      seen.current = true;
      if (node.handlers.appear) ctx.dispatch(node, 'appear', {}, false, path);
    } else if (!visible && seen.current && node.handlers.disappear) {
      seen.current = false;
      ctx.dispatch(node, 'disappear', {}, false, path);
    }
  });
  const label = node.a11y?.role === 'region' ? node.a11y.label : undefined;
  const grow = sectionGrowChild(node);
  return (
    <section ref={ref} className="wv-section" style={style} data-wv-key={path} {...(label ? { 'aria-label': label } : {})}>
      {grow ? <NodeView key={grow} node={node.children.find((c) => c.key === grow)!} ctx={ctx} path={childPath(path, grow)} parentDir="column" grow /> : renderChildren(node, ctx, path, 'column')}
    </section>
  );
}

function Container({ p, type, dir, className, extra }: { p: NodeProps; type: string; dir: 'row' | 'column'; className?: string; extra?: CSSProperties }): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const bs = boxStyle(type, node.props, ctx.theme);
  const style = { ...boxCss(bs, parentDir, bgUrl(p)), ...extra };
  if (p.grow) Object.assign(style, GROW);
  const tappable = !!node.handlers.tap;
  const lp = useLongPress(node.handlers.longpress ? () => ctx.dispatch(node, 'longpress', {}, true, path) : undefined);
  const tap = tappable ? tapHandlers(node, ctx, path) : undefined;
  const label = node.a11y?.label;
  const named = tappable ? tapName(node) : {};
  const attrs = tappable
    ? { ...tap, ...named, className: `${className ?? ''} wv-tap wv-hit`.trim() }
    : { className, ...(node.a11y?.role === 'group' && label ? { role: 'group', 'aria-label': label } : {}) };
  return (
    <div {...attrs} {...lp} style={style} data-wv-key={path}>
      {renderChildren(node, ctx, path, bs.layered ? 'layer' : dir, null)}
    </div>
  );
}

export function Box(p: NodeProps): ReactNode {
  return <Container p={p} type="Box" dir={p.node.props.direction === 'row' ? 'row' : 'column'} />;
}
export function Stack(p: NodeProps): ReactNode {
  return <Container p={p} type="Stack" dir="column" />;
}
export function Row(p: NodeProps): ReactNode {
  return <Container p={p} type="Row" dir="row" />;
}
export function Layer(p: NodeProps): ReactNode {
  return <Container p={p} type="Layer" dir="column" className="wv-layer" />;
}

export function Grid(p: NodeProps): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const bs = boxStyle('Grid', node.props, ctx.theme);
  const cols = typeof node.props.columns === 'number' ? Math.max(1, Math.min(12, Math.round(node.props.columns))) : 2;
  const gap = cssDim(bs.gap) ?? '0px';
  const min = dim(node.props.minColumnWidth);
  // Equal columns; with minColumnWidth the count drops until each column is at least that wide (auto-fit).
  const track = min ? `repeat(auto-fit, minmax(max(${cssDim(min)}, calc((100% - ${cols - 1} * ${gap}) / ${cols})), 1fr))` : `repeat(${cols}, minmax(0, 1fr))`;
  const style: CSSProperties = { ...boxCss(bs, parentDir, bgUrl(p)), display: 'grid', gridTemplateColumns: track, columnGap: gap, rowGap: cssDim(bs.rowGap) ?? gap, alignItems: bs.align === 'flex-start' ? 'start' : bs.align === 'flex-end' ? 'end' : bs.align };
  delete style.flexDirection;
  delete style.gap;
  if (p.grow) Object.assign(style, GROW);
  return (
    <div style={style} data-wv-key={path}>
      {renderChildren(node, ctx, path, 'column')}
    </div>
  );
}

export function Spacer(p: NodeProps): ReactNode {
  const size = p.node.props.size;
  const s: CSSProperties = isLengthValue(size)
    ? p.parentDir === 'row'
      ? { width: cssDim(dim(size)), flex: 'none' }
      : { height: cssDim(dim(size)), flex: 'none' }
    : { flex: '1 1 0' };
  return <div aria-hidden="true" style={s} data-wv-key={p.path} />;
}

export function Divider(p: NodeProps): ReactNode {
  const { node, ctx } = p;
  const vertical = node.props.orientation === 'vertical';
  const th = isLengthValue(node.props.thickness) ? node.props.thickness.value : 1;
  const inset = isLengthValue(node.props.inset) ? node.props.inset.value : 0;
  const color = colorHex(node.props.color) ?? ctx.theme.color('divider');
  const s: CSSProperties = vertical
    ? { width: th, alignSelf: 'stretch', background: color, marginTop: inset, marginBottom: inset, flex: 'none' }
    : { height: th, width: 'auto', alignSelf: 'stretch', background: color, marginLeft: inset, marginRight: inset, flex: 'none' };
  return <div role="none" aria-hidden="true" style={s} data-wv-key={p.path} />;
}

export function Scroll(p: NodeProps): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const bs = boxStyle('Scroll', node.props, ctx.theme);
  const horizontal = node.props.axis !== 'vertical';
  const style = boxCss(bs, parentDir, bgUrl(p));
  const cls = `${horizontal ? 'wv-scroll-x' : 'wv-scroll-y'}${node.props.snap === true ? ' wv-snap' : ''}`;
  return (
    <div role="group" tabIndex={0} className={cls} style={{ ...style, flexWrap: 'nowrap' }} data-wv-key={path} {...(horizontal ? { 'data-wv-gesture': 'x' } : {})}>
      {renderChildren(node, ctx, path, horizontal ? 'row' : 'column').map((c, i) => (
        <div key={i} style={{ flex: 'none', display: 'flex', flexDirection: 'column' }}>
          {c}
        </div>
      ))}
    </div>
  );
}

export function Card(p: NodeProps): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const bs = boxStyle('Card', node.props, ctx.theme);
  const style: CSSProperties = { ...boxCss(bs, parentDir, bgUrl(p)), overflow: 'hidden', color: ctx.theme.color('onSurfaceRaised') };
  const media = node.children.some((c) => c.slot === 'media');
  const tappable = !!node.handlers.tap;
  const lp = useLongPress(node.handlers.longpress ? () => ctx.dispatch(node, 'longpress', {}, true, path) : undefined);
  if (p.grow) Object.assign(style, GROW);
  const attrs = tappable ? { ...tapHandlers(node, ctx, path), ...tapName(node), className: 'wv-tap' } : node.props.label ? { role: 'group', 'aria-label': String(node.props.label) } : {};
  const pad = { top: style.paddingTop, right: style.paddingRight, bottom: style.paddingBottom, left: style.paddingLeft };
  if (media) {
    style.paddingTop = 0;
    style.paddingLeft = 0;
    style.paddingRight = 0;
    style.paddingBottom = 0;
  }
  const dir: ParentDir = 'column';
  return (
    <div {...attrs} {...lp} style={style} data-wv-key={path}>
      {media ? <div style={{ display: 'flex', flexDirection: 'column' }}>{renderChildren(node, ctx, path, dir, 'media')}</div> : null}
      {media ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: style.gap, alignItems: style.alignItems, justifyContent: style.justifyContent, paddingTop: pad.top, paddingRight: pad.right, paddingBottom: pad.bottom, paddingLeft: pad.left }}>
          {renderChildren(node, ctx, path, dir, null)}
        </div>
      ) : (
        renderChildren(node, ctx, path, dir, null)
      )}
    </div>
  );
}
