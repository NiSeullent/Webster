/** Navigation components: Link, Button, IconButton, Tabs, Tab, Accordion, AccordionItem, Sheet, PageIndicator, NextHint. */
import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { buttonHeight, colorHex, isLengthValue, sizeStep, t, textStyle, variantColors } from '@webster/runtime';
import { useLongPress } from '../hooks.js';
import { domId } from '../context.js';
import { Icon, childPath, renderChildren, type NodeProps } from '../render.js';
import { textCss } from '../styles.js';

/** R-10.7 safe links: `href` only for internal or link-shim URLs; activation always goes through the runtime. */
export function Link(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const href = typeof node.props.linkHref === 'string' ? node.props.linkHref : undefined;
  const color = colorHex(node.props.color) ?? ctx.theme.color('link');
  const underline = node.props.underline !== false || ctx.theme.highContrast;
  const activate = (e: { preventDefault(): void; stopPropagation(): void }): void => {
    e.preventDefault();
    e.stopPropagation();
    if (node.handlers.tap) ctx.dispatch(node, 'tap', {}, true, path);
  };
  return (
    <a
      className="wv-link wv-hit"
      href={href}
      rel="noopener noreferrer nofollow ugc"
      role="link"
      tabIndex={0}
      style={{ color, textDecoration: underline ? 'underline' : 'none', cursor: 'pointer' }}
      onClick={activate}
      onAuxClick={activate}
      onKeyDown={(e) => {
        if (e.key === 'Enter') activate(e);
      }}
      data-wv-key={path}
    >
      {renderChildren(node, ctx, path, 'row')}
    </a>
  );
}

function Spinner({ size = 16 }: { size?: number }): ReactNode {
  return (
    <span className="wv-spin" aria-hidden="true" style={{ display: 'inline-flex' }}>
      <Icon name="loader" size={size} />
    </span>
  );
}

export function ButtonView({ p, label, icon, variant, size, disabled, busy, full, onTap }: { p: NodeProps; label: string; icon?: string | undefined; variant: unknown; size: unknown; disabled: boolean; busy: boolean; full: boolean; onTap: () => void }): ReactNode {
  const { node, ctx, path } = p;
  const colors = variantColors(variant as never, ctx.theme);
  const h = buttonHeight(size as never, ctx.theme);
  const lp = useLongPress(node.handlers.longpress ? () => ctx.dispatch(node, 'longpress', {}, true, path) : undefined);
  const style: CSSProperties = {
    ...textCss(textStyle('Button', node.props, ctx.theme, ctx.appearance), ctx.scopeFont),
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: h,
    padding: `0 ${size === 'sm' ? 14 : 20}px`,
    borderRadius: ctx.theme.px('radius.md') ? Math.min(ctx.theme.px('radius.md'), h / 2) : 12,
    background: colors.bg,
    color: colors.fg,
    border: colors.border ? `1px solid ${colors.border}` : 'none',
    opacity: disabled ? ctx.theme.number('opacity.disabled') || 0.38 : 1,
    width: full ? '100%' : undefined,
    alignSelf: full ? 'stretch' : undefined,
    whiteSpace: 'nowrap',
  };
  return (
    <button
      type="button"
      className="wv-hit"
      style={style}
      disabled={disabled}
      aria-busy={busy || undefined}
      data-wv-key={path}
      {...lp}
      onClick={(e) => {
        e.stopPropagation();
        if (lp.fired.current) return;
        if (!disabled && !busy) onTap();
      }}
    >
      {busy ? <Spinner /> : icon ? <Icon name={icon} size={18} ctx={ctx} path={path} /> : null}
      <span>{label}</span>
    </button>
  );
}

export function Button(p: NodeProps): ReactNode {
  const pr = p.node.props;
  return (
    <ButtonView
      p={p}
      label={String(pr.label ?? '')}
      icon={typeof pr.icon === 'string' ? pr.icon : undefined}
      variant={pr.variant}
      size={pr.size}
      disabled={pr.disabled === true}
      busy={pr.loading === true}
      full={pr.full === true}
      onTap={() => p.node.handlers.tap && p.ctx.dispatch(p.node, 'tap', {}, true, p.path)}
    />
  );
}

export function IconButton(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const colors = variantColors(node.props.variant, ctx.theme);
  const box = sizeStep(node.props.size, ctx.theme, 'control');
  const disabled = node.props.disabled === true;
  const label = String(node.props.label ?? '');
  const lp = useLongPress(node.handlers.longpress ? () => ctx.dispatch(node, 'longpress', {}, true, path) : undefined);
  return (
    <button
      type="button"
      className="wv-hit"
      aria-label={label}
      title={label}
      disabled={disabled}
      {...lp}
      onClick={(e) => {
        e.stopPropagation();
        if (!lp.fired.current && !disabled && node.handlers.tap) ctx.dispatch(node, 'tap', {}, true, path);
      }}
      style={{ width: box, height: box, borderRadius: box / 2, background: colors.bg, color: colors.fg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.38 : 1, flex: 'none' }}
      data-wv-key={path}
    >
      <Icon name={String(node.props.icon ?? '')} size={sizeStep(node.props.size, ctx.theme, 'icon')} ctx={ctx} path={path} />
    </button>
  );
}

export function Tabs(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const tabs = node.children.filter((c) => c.type === 'Tab');
  const selected = typeof node.props.selected === 'number' ? node.props.selected : 0;
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const pill = node.props.variant === 'pill';
  const select = (i: number, focus = false): void => {
    const n = Math.max(0, Math.min(tabs.length - 1, i));
    if (node.handlers.change && n !== selected) ctx.dispatch(node, 'change', { index: n }, true, path);
    if (focus) refs.current[n]?.focus();
  };
  const onKey = (e: KeyboardEvent): void => {
    const keys: Record<string, number> = { ArrowRight: selected + 1, ArrowLeft: selected - 1, Home: 0, End: tabs.length - 1 };
    if (e.key in keys) {
      e.preventDefault();
      select(keys[e.key]!, true);
    }
  };
  const label = textCss(textStyle('Tab', {}, ctx.theme, ctx.appearance), ctx.scopeFont);
  const sel = tabs[selected];
  return (
    <div data-wv-key={path} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div role="tablist" className="wv-scroll-x" data-wv-gesture="x" onKeyDown={onKey} style={{ display: 'flex', gap: pill ? 8 : 0, borderBottom: pill ? undefined : `1px solid ${ctx.theme.color('divider')}` }}>
        {tabs.map((tab, i) => {
          const isSel = i === selected;
          const tabId = domId(ctx, childPath(path, tab.key), 'tab');
          const panelId = domId(ctx, childPath(path, tab.key), 'panel');
          return (
            <button
              key={tab.key}
              ref={(el) => {
                refs.current[i] = el;
              }}
              id={tabId}
              type="button"
              role="tab"
              aria-selected={isSel}
              aria-controls={panelId}
              tabIndex={isSel ? 0 : -1}
              onClick={() => select(i)}
              style={{
                ...label,
                minHeight: 44,
                padding: '0 14px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                whiteSpace: 'nowrap',
                color: isSel ? (pill ? ctx.theme.color('onPrimary') : ctx.theme.color('primary')) : ctx.theme.color('muted'),
                background: pill && isSel ? ctx.theme.color('primary') : 'transparent',
                borderRadius: pill ? 999 : 0,
                borderBottom: pill ? undefined : `2px solid ${isSel ? ctx.theme.color('primary') : 'transparent'}`,
              }}
            >
              {typeof tab.props.icon === 'string' ? <Icon name={tab.props.icon} size={16} /> : null}
              {String(tab.props.label ?? '')}
              {typeof tab.props.badge === 'string' ? (
                <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 999, background: ctx.theme.color('accent'), color: ctx.theme.color('onAccent') }}>{tab.props.badge}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {sel ? (
        <div role="tabpanel" id={domId(ctx, childPath(path, sel.key), 'panel')} aria-labelledby={domId(ctx, childPath(path, sel.key), 'tab')} tabIndex={0} style={{ display: 'flex', flexDirection: 'column' }}>
          {renderChildren(sel, ctx, childPath(path, sel.key), 'column')}
        </div>
      ) : null}
    </div>
  );
}

/** Tab is rendered by Tabs; standalone it shows its panel content. */
export function Tab(p: NodeProps): ReactNode {
  return <div data-wv-key={p.path}>{renderChildren(p.node, p.ctx, p.path, 'column')}</div>;
}

export function Accordion(p: NodeProps): ReactNode {
  const gap = isLengthValue(p.node.props.gap) ? p.node.props.gap.value : 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap }} data-wv-key={p.path}>
      {renderChildren(p.node, p.ctx, p.path, 'column')}
    </div>
  );
}

export function AccordionItem(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const open = node.props.open === true;
  const btnId = domId(ctx, path, 'hdr');
  const regionId = domId(ctx, path, 'rgn');
  return (
    <div data-wv-key={path} style={{ borderBottom: `1px solid ${ctx.theme.color('divider')}` }}>
      <h3 style={{ margin: 0 }}>
        <button
          type="button"
          id={btnId}
          aria-expanded={open}
          aria-controls={regionId}
          onClick={() => node.handlers.toggle && ctx.dispatch(node, 'toggle', { open: !open }, true, path)}
          style={{ ...textCss(textStyle('Text', {}, ctx.theme, ctx.appearance, 'label'), ctx.scopeFont), width: '100%', minHeight: 48, display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
        >
          <span>{String(node.props.title ?? '')}</span>
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={20} />
        </button>
      </h3>
      {open ? (
        <div id={regionId} role="region" aria-labelledby={btnId} style={{ paddingBottom: 12, display: 'flex', flexDirection: 'column' }}>
          {renderChildren(node, ctx, path, 'column')}
        </div>
      ) : null}
    </div>
  );
}

export function Sheet(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const open = node.props.open === true;
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLSpanElement>(null);
  const title = String(node.props.title ?? '');
  const titleId = domId(ctx, path, 'title');
  const detent = node.props.detent === 'half' ? '50cqh' : node.props.detent === 'full' ? '100cqh' : undefined;
  const close = (): void => {
    if (node.handlers.close) ctx.dispatch(node, 'close', {}, true, path);
  };
  useEffect(() => {
    if (!open) return;
    const prev = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
    panel.current?.focus();
    return () => {
      (trigger.current?.querySelector('button,[tabindex]') as HTMLElement | null)?.focus?.() ?? prev?.focus?.();
    };
  }, [open]);
  const trap = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab' || !panel.current) return;
    const f = panel.current.querySelectorAll<HTMLElement>('button,a,input,select,textarea,[tabindex]:not([tabindex="-1"])');
    if (!f.length) return;
    const first = f[0]!;
    const last = f[f.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <>
      <span
        ref={trigger}
        style={{ display: 'contents' }}
        onClickCapture={() => {
          if (!open && node.handlers.open) ctx.dispatch(node, 'open', {}, true, path);
        }}
      >
        {renderChildren(node, ctx, path, 'column', 'trigger')}
      </span>
      {open ? (
        <div className="wv-dialog-layer" style={{ position: 'fixed' }} data-wv-key={path}>
          <div className="wv-sheet-backdrop" onClick={close} aria-hidden="true" />
          <div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            onKeyDown={trap}
            style={{ position: 'relative', background: ctx.theme.color('surfaceRaised'), color: ctx.theme.color('onSurfaceRaised'), borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '92cqh', height: detent, overflowY: 'auto', overscrollBehavior: 'contain', padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h2 id={titleId} style={textCss(textStyle('Heading', { level: 3 }, ctx.theme, ctx.appearance), ctx.scopeFont)}>
                {title}
              </h2>
              <button type="button" className="wv-hit" aria-label={t('close', ctx.uiLang)} onClick={close} style={{ width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="x" size={22} />
              </button>
            </div>
            {renderChildren(node, ctx, path, 'column', null)}
          </div>
        </div>
      ) : null}
    </>
  );
}

export function PageIndicator(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const i = typeof node.props.pageIndex === 'number' ? node.props.pageIndex : 0;
  const n = typeof node.props.pageCount === 'number' ? node.props.pageCount : 1;
  const color = colorHex(node.props.color) ?? ctx.theme.color('onSurface');
  const style = node.props.style;
  const label = node.a11y?.label ?? '';
  if (style === 'count') {
    return (
      <span role="text" aria-label={label} style={{ color, fontVariantNumeric: 'tabular-nums' }} data-wv-key={path}>
        <span aria-hidden="true">{`${i + 1} / ${n}`}</span>
      </span>
    );
  }
  if (style === 'bar') {
    return (
      <div role="img" aria-label={label} style={{ height: 4, borderRadius: 2, background: `${color.slice(0, 7)}33`, overflow: 'hidden', width: '100%' }} data-wv-key={path}>
        <div style={{ width: `${((i + 1) / Math.max(1, n)) * 100}%`, height: '100%', background: color }} />
      </div>
    );
  }
  return (
    <div role="img" aria-label={label} style={{ display: 'flex', gap: 6, alignSelf: 'center' }} data-wv-key={path}>
      {Array.from({ length: Math.min(n, 30) }, (_, k) => (
        <span key={k} style={{ width: 6, height: 6, borderRadius: 3, background: color, opacity: k === i ? 1 : 0.35 }} />
      ))}
    </div>
  );
}

export function NextHint(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  if (node.props.hidden === true) return null;
  const color = colorHex(node.props.color) ?? ctx.theme.color('muted');
  const label = String(node.props.label ?? t('next', ctx.uiLang));
  return (
    <button type="button" className="wv-hit" onClick={() => node.handlers.tap && ctx.dispatch(node, 'tap', {}, true, path)} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', alignSelf: 'center', color, minHeight: 44, minWidth: 44 }} data-wv-key={path}>
      <Icon name="chevron-up" size={22} />
      <span style={{ fontSize: 13 }}>{label}</span>
    </button>
  );
}
