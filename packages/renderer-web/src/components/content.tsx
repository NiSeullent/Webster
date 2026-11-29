/** Content components: Text, Heading, RichText, Quote, Stat, List, ListItem, Timeline, TimelineItem, Badge, Tag, Icon. */
import { createElement, type CSSProperties, type ReactNode } from 'react';
import type { RenderValue } from '@webster/wir';
import { colorHex, isLengthValue, textStyle, toneColors, type RichBlock, type RichInline } from '@webster/runtime';
import { tapHandlers } from '../a11y.js';
import { Icon as IconSvg, renderChildren, type NodeProps } from '../render.js';
import { textCss } from '../styles.js';

function ts(p: NodeProps, type = p.node.type, token?: string): CSSProperties {
  return textCss(textStyle(type, p.node.props, p.ctx.theme, p.ctx.appearance, token), p.ctx.scopeFont);
}

export function Text(p: NodeProps): ReactNode {
  const style = ts(p);
  if (p.node.props.selectable !== true) style.userSelect = 'none';
  if (p.node.props.variant === 'caption' && !colorHex(p.node.props.color)) style.color = p.ctx.theme.color('muted');
  return (
    <p style={style} data-wv-key={p.path}>
      {renderChildren(p.node, p.ctx, p.path, 'row')}
    </p>
  );
}

export function Heading(p: NodeProps): ReactNode {
  const level = p.node.a11y?.level ?? 2;
  return createElement(`h${level}`, { style: ts(p), 'data-wv-key': p.path }, ...renderChildren(p.node, p.ctx, p.path, 'row'));
}

function inline(nodes: readonly RichInline[], p: NodeProps, linkColor: string): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return n.v;
      case 'b':
        return <strong key={i}>{inline(n.c, p, linkColor)}</strong>;
      case 'i':
        return <em key={i}>{inline(n.c, p, linkColor)}</em>;
      case 'code':
        return (
          <code key={i} style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: '0.9em' }}>
            {n.v}
          </code>
        );
      case 'link': {
        const activate = (e: { preventDefault(): void }): void => {
          e.preventDefault();
          if (p.node.handlers.link) p.ctx.dispatch(p.node, 'link', { url: n.url }, true, p.path);
        };
        return (
          <a
            key={i}
            className="wv-link"
            href={/^https?:/.test(n.url) ? n.url : undefined}
            rel="noopener noreferrer nofollow ugc"
            style={{ color: linkColor }}
            onClick={activate}
            onAuxClick={activate}
            onKeyDown={(e) => (e.key === 'Enter' ? activate(e) : undefined)}
            tabIndex={0}
          >
            {inline(n.c, p, linkColor)}
          </a>
        );
      }
    }
  });
}

export function RichText(p: NodeProps): ReactNode {
  const style = ts(p, 'Text');
  const ast = (Array.isArray(p.node.props.ast) ? p.node.props.ast : []) as unknown as RichBlock[];
  const linkColor = colorHex(p.node.props.linkColor) ?? p.ctx.theme.color('link');
  const gap = Math.round(((style.fontSize ? parseFloat(String(style.fontSize)) : 16) * 0.75) * 100) / 100;
  return (
    <div style={{ ...style, display: 'flex', flexDirection: 'column', gap }} data-wv-key={p.path}>
      {ast.map((b, i) => {
        switch (b.t) {
          case 'p':
            return <p key={i}>{inline(b.c, p, linkColor)}</p>;
          case 'h':
            return createElement(`h${Math.min(6, b.level + 1)}`, { key: i, style: { ...ts(p, 'Heading', b.level === 2 ? 'h3' : 'h4') } }, ...inline(b.c, p, linkColor));
          case 'ul':
            return (
              <ul key={i}>
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it, p, linkColor)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={i}>
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it, p, linkColor)}</li>
                ))}
              </ol>
            );
          case 'quote':
            return (
              <blockquote key={i} style={{ borderLeft: `3px solid ${p.ctx.theme.color('divider')}`, paddingLeft: 12 }}>
                {inline(b.c, p, linkColor)}
              </blockquote>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}

export function Quote(p: NodeProps): ReactNode {
  const style = ts(p);
  const cite = typeof p.node.props.cite === 'string' ? p.node.props.cite : undefined;
  return (
    <figure style={{ margin: 0, borderLeft: `3px solid ${p.ctx.theme.color('accent')}`, paddingLeft: 16 }} data-wv-key={p.path}>
      <blockquote style={style}>{renderChildren(p.node, p.ctx, p.path, 'row')}</blockquote>
      {cite ? <figcaption style={{ ...ts(p, 'Text', 'caption'), color: p.ctx.theme.color('muted'), marginTop: 6 }}>— {cite}</figcaption> : null}
    </figure>
  );
}

export function Stat(p: NodeProps): ReactNode {
  const { node, ctx } = p;
  const tone = toneColors(node.props.tone, ctx.theme);
  const align = textStyle('Stat', node.props, ctx.theme, ctx.appearance).align;
  return (
    <div role="group" aria-label={node.a11y?.label} style={{ display: 'flex', flexDirection: 'column', textAlign: align, alignItems: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start' }} data-wv-key={p.path}>
      <span aria-hidden="true" style={ts(p, 'Stat', 'h2')}>
        {String(node.props.value ?? '')}
      </span>
      <span aria-hidden="true" style={{ ...ts(p, 'Text', 'label'), color: ctx.theme.color('muted') }}>
        {String(node.props.label ?? '')}
      </span>
      {typeof node.props.delta === 'string' ? (
        <span aria-hidden="true" style={{ ...ts(p, 'Text', 'caption'), color: node.props.tone === 'neutral' ? ctx.theme.color('muted') : tone.bg }}>
          {node.props.delta}
        </span>
      ) : null}
    </div>
  );
}

export function List(p: NodeProps): ReactNode {
  const { node, ctx } = p;
  const ordered = node.props.ordered === true || node.props.marker === 'number';
  const marker = String(node.props.marker ?? 'bullet');
  const gap = isLengthValue(node.props.gap) ? node.props.gap.value : 0;
  const listStyle = ordered ? 'decimal' : marker === 'bullet' ? 'disc' : 'none';
  return createElement(
    ordered ? 'ol' : 'ul',
    { style: { display: 'flex', flexDirection: 'column', gap, listStyleType: listStyle, paddingLeft: listStyle === 'none' ? 0 : '1.4em', ...ts(p, 'Text', 'body') }, 'data-wv-marker': marker, 'data-wv-key': p.path },
    ...renderChildren(node, ctx, p.path, 'column'),
  );
}

export function ListItem(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const icon = typeof node.props.icon === 'string' ? node.props.icon : undefined;
  const trailing = typeof node.props.trailing === 'string' ? node.props.trailing : undefined;
  const content = (
    <span style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: node.handlers.tap ? 44 : undefined }}>
      {icon ? <IconSvg name={icon} size={20} ctx={ctx} path={path} /> : null}
      <span style={{ flex: '1 1 auto', minWidth: 0 }}>{renderChildren(node, ctx, path, 'column')}</span>
      {trailing ? <span style={{ color: ctx.theme.color('muted') }}>{trailing}</span> : null}
    </span>
  );
  return (
    <li data-wv-key={path}>
      {node.handlers.tap ? (
        <div {...tapHandlers(node, ctx, path)} className="wv-tap" {...(node.a11y?.label ? { 'aria-label': node.a11y.label } : {})}>
          {content}
        </div>
      ) : (
        content
      )}
    </li>
  );
}

export function Timeline(p: NodeProps): ReactNode {
  const gap = isLengthValue(p.node.props.gap) ? p.node.props.gap.value : 16;
  return (
    <ol style={{ listStyle: 'none', padding: 0, display: 'flex', flexDirection: 'column', gap }} data-wv-key={p.path}>
      {renderChildren(p.node, p.ctx, p.path, 'column')}
    </ol>
  );
}

export function TimelineItem(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const tone = toneColors(node.props.tone, ctx.theme);
  const icon = typeof node.props.icon === 'string' ? node.props.icon : undefined;
  return (
    <li style={{ display: 'flex', gap: 12 }} data-wv-key={path}>
      <span aria-hidden="true" style={{ width: 24, height: 24, borderRadius: 12, background: node.props.tone === 'neutral' ? ctx.theme.color('primary') : tone.bg, color: node.props.tone === 'neutral' ? ctx.theme.color('onPrimary') : tone.fg, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
        {icon ? <IconSvg name={icon} size={14} ctx={ctx} path={path} /> : null}
      </span>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
        {typeof node.props.date === 'string' ? <span style={{ ...ts(p, 'Text', 'caption'), color: ctx.theme.color('muted') }}>{node.props.date}</span> : null}
        <span style={ts(p, 'Text', 'label')}>{String(node.props.title ?? '')}</span>
        {renderChildren(node, ctx, path, 'column')}
      </div>
    </li>
  );
}

function chipStyle(p: NodeProps, tone: RenderValue | undefined, variant: string, selected = false): CSSProperties {
  const t = toneColors(tone, p.ctx.theme);
  const base: CSSProperties = { ...ts(p, 'Badge', 'label'), display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 999, padding: '4px 10px', whiteSpace: 'nowrap', alignSelf: 'flex-start' };
  if (variant === 'solid' || selected) return { ...base, background: tone === 'neutral' && selected ? p.ctx.theme.color('primary') : t.bg, color: tone === 'neutral' && selected ? p.ctx.theme.color('onPrimary') : t.fg };
  if (variant === 'outline') return { ...base, border: `1px solid ${tone === 'neutral' ? p.ctx.theme.color('outline') : t.bg}`, color: tone === 'neutral' ? p.ctx.theme.color('onSurface') : t.bg };
  return { ...base, background: t.soft, color: tone === 'neutral' ? p.ctx.theme.color('onSurfaceAlt') : p.ctx.theme.color('onSurface') };
}

export function Badge(p: NodeProps): ReactNode {
  return (
    <span style={chipStyle(p, p.node.props.tone, String(p.node.props.variant ?? 'soft'))} data-wv-key={p.path}>
      {renderChildren(p.node, p.ctx, p.path, 'row')}
    </span>
  );
}

export function Tag(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const toggle = node.props.toggle === true;
  const selected = node.props.selected === true;
  const icon = typeof node.props.icon === 'string' ? node.props.icon : undefined;
  const content = (
    <>
      {icon ? <IconSvg name={icon} size={14} ctx={ctx} path={path} /> : null}
      {renderChildren(node, ctx, path, 'row')}
    </>
  );
  const style = { ...chipStyle(p, node.props.tone, 'outline', selected), minHeight: 32 };
  if (toggle || node.handlers.tap) {
    return (
      <button
        type="button"
        className="wv-hit"
        aria-pressed={toggle ? selected : undefined}
        style={style}
        data-wv-key={path}
        onClick={() => {
          if (toggle && node.handlers.change) ctx.dispatch(node, 'change', { value: !selected }, true, path);
          if (node.handlers.tap) ctx.dispatch(node, 'tap', {}, true, path);
        }}
      >
        {content}
      </button>
    );
  }
  return (
    <span style={style} data-wv-key={path}>
      {content}
    </span>
  );
}

export function IconNode(p: NodeProps): ReactNode {
  const size = isLengthValue(p.node.props.size) ? p.node.props.size.value : 24;
  const label = typeof p.node.props.label === 'string' ? p.node.props.label : undefined;
  return (
    <span style={{ display: 'inline-flex', color: colorHex(p.node.props.color) }} data-wv-key={p.path}>
      <IconSvg name={String(p.node.props.name ?? '')} size={size} label={label} ctx={p.ctx} path={p.path} />
    </span>
  );
}
