/** Social, commerce and feedback components. Social actions call PlatformHost through the runtime's default actions. */
import { createElement, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { RenderValue } from '@webster/wir';
import {
  colorHex,
  countdownText,
  formatNumber,
  isAssetValue,
  isLengthValue,
  minorUnitsToMajor,
  reactionIcon,
  sizeStep,
  socialIcon,
  t,
  textStyle,
  toneColors,
} from '@webster/runtime';
import { tapHandlers } from '../a11y.js';
import { useTicker } from '../hooks.js';
import { BoundaryPlaceholder, Icon, renderChildren, type NodeProps } from '../render.js';
import { textCss } from '../styles.js';
import { Picture } from './media.js';
import { ButtonView } from './navigation.js';

const ts = (p: NodeProps, token: string, type = 'Text'): CSSProperties => textCss(textStyle(type, {}, p.ctx.theme, p.ctx.appearance, token), p.ctx.scopeFont);

export function FollowButton(p: NodeProps): ReactNode {
  const { node } = p;
  const following = node.props.following === true;
  return (
    <ButtonView
      p={p}
      label={node.a11y?.label ?? ''}
      icon={following ? 'check' : 'plus'}
      variant={following ? 'secondary' : node.props.variant === 'secondary' ? 'secondary' : 'primary'}
      size={node.props.size === 'sm' || node.props.size === 'xs' ? 'sm' : node.props.size === 'lg' || node.props.size === 'xl' || node.props.size === 'xxl' ? 'lg' : 'md'}
      disabled={false}
      busy={node.props.busy === true}
      full={false}
      onTap={() => p.ctx.dispatch(node, 'tap', {}, true, p.path)}
    />
  );
}

export function ShareButton(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const label = typeof node.props.label === 'string' ? node.props.label : undefined;
  if (!label) {
    return (
      <button type="button" className="wv-hit" aria-label={t('share', ctx.uiLang)} onClick={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ width: 44, height: 44, borderRadius: 22, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: node.props.variant === 'ghost' ? 'transparent' : ctx.theme.color('secondary'), color: node.props.variant === 'ghost' ? ctx.theme.color('primary') : ctx.theme.color('onSecondary'), flex: 'none' }} data-wv-key={path}>
        <Icon name="share" size={20} />
      </button>
    );
  }
  return <ButtonView p={p} label={label} icon="share" variant={node.props.variant} size="md" disabled={false} busy={false} full={false} onTap={() => ctx.dispatch(node, 'tap', {}, true, path)} />;
}

export function ReactionBar(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const kinds = Array.isArray(node.props.kinds) ? (node.props.kinds as RenderValue[]).filter((k): k is string => typeof k === 'string' && ['like', 'love', 'wow', 'fire', 'clap'].includes(k)) : [];
  const counts = (node.props.counts ?? {}) as Record<string, RenderValue>;
  const active = typeof node.props.active === 'string' ? node.props.active : null;
  return (
    <div role="toolbar" aria-label={t('reaction_like', ctx.uiLang)} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} data-wv-key={path}>
      {kinds.map((k) => {
        const n = typeof counts[k] === 'number' ? (counts[k] as number) : undefined;
        const on = active === k;
        const name = t(`reaction_${k}` as 'reaction_like', ctx.uiLang);
        const label = node.props.showCounts !== false && n !== undefined ? `${name}, ${formatNumber(n, 'compact', 'KRW', ctx.formatLang)}` : name;
        return (
          <button
            key={k}
            type="button"
            className="wv-hit"
            aria-pressed={on}
            aria-label={label}
            onClick={() => node.handlers.react && ctx.dispatch(node, 'react', { kind: k, active: !on }, true, path)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 40, padding: '0 12px', borderRadius: 999, border: `1px solid ${on ? ctx.theme.color('primary') : ctx.theme.color('outline')}`, background: on ? ctx.theme.color('primary') : 'transparent', color: on ? ctx.theme.color('onPrimary') : ctx.theme.color('onSurface') }}
          >
            <Icon name={reactionIcon(k)} size={18} />
            {node.props.showCounts !== false && n !== undefined ? <span aria-hidden="true">{formatNumber(n, 'compact', 'KRW', ctx.formatLang)}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export function GuestbookWidget(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const [draft, setDraft] = useState('');
  const title = typeof node.props.title === 'string' ? node.props.title : t('guestbook', ctx.uiLang);
  const entries = Array.isArray(node.props.entries) ? (node.props.entries as Array<Record<string, RenderValue>>) : [];
  const busy = node.props.busy === true;
  return (
    <section aria-label={title} style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16, borderRadius: 14, background: ctx.theme.color('surfaceRaised'), color: ctx.theme.color('onSurfaceRaised') }} data-wv-key={path}>
      <h3 style={ts(p, 'h4', 'Heading')}>{title}</h3>
      {entries.length ? (
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {entries.map((e, i) => (
            <li key={i} style={{ display: 'flex', flexDirection: 'column' }}>
              <span style={{ ...ts(p, 'label'), color: ctx.theme.color('muted') }}>{String(e.author ?? '')}</span>
              <span style={ts(p, 'body')}>{String(e.body ?? '')}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {node.props.allowSign !== false && node.handlers.sign ? (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const m = draft.trim();
            if (!m || busy) return;
            ctx.dispatch(node, 'sign', { message: m }, true, path);
            setDraft('');
          }}
          style={{ display: 'flex', gap: 8 }}
        >
          <label className="wv-sr" htmlFor={`${path}-gb`}>
            {t('guestbookSign', ctx.uiLang)}
          </label>
          <input id={`${path}-gb`} className="wv-input" value={draft} maxLength={500} placeholder={t('guestbookPlaceholder', ctx.uiLang)} onChange={(e) => setDraft(e.currentTarget.value)} />
          <button type="submit" disabled={busy} className="wv-hit" style={{ padding: '0 16px', borderRadius: 8, background: ctx.theme.color('primary'), color: ctx.theme.color('onPrimary'), minHeight: 44 }}>
            {t('guestbookSend', ctx.uiLang)}
          </button>
        </form>
      ) : null}
      {node.handlers.tap ? (
        <button type="button" className="wv-link" onClick={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ alignSelf: 'flex-start', minHeight: 44 }}>
          {t('guestbookOpen', ctx.uiLang)}
        </button>
      ) : null}
    </section>
  );
}

export function CommentsWidget(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  return (
    <button type="button" className="wv-hit" onClick={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '0 14px', borderRadius: 12, background: ctx.theme.color('surfaceAlt'), color: ctx.theme.color('onSurfaceAlt'), alignSelf: 'flex-start' }} data-wv-key={path}>
      <Icon name="message-circle" size={20} />
      <span>{node.a11y?.label}</span>
    </button>
  );
}

export function SocialLinks(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const links = Array.isArray(node.props.links) ? (node.props.links as Array<Record<string, RenderValue>>) : [];
  const buttons = node.props.style === 'buttons';
  const size = sizeStep(node.props.size, ctx.theme, 'control');
  const gap = isLengthValue(node.props.gap) ? node.props.gap.value : 8;
  const origin = ctx.instance.url.websterOrigins[0];
  return (
    <ul style={{ listStyle: 'none', padding: 0, display: 'flex', flexDirection: buttons ? 'column' : 'row', flexWrap: 'wrap', gap }} data-wv-key={path}>
      {links.map((l, i) => {
        const url = String(l.url ?? '');
        const kind = String(l.kind ?? 'web');
        const label = typeof l.label === 'string' ? l.label : kind;
        const href = origin ? `${origin.replace(/\/+$/, '')}/l?u=${encodeURIComponent(url)}` : undefined;
        const open = (e: { preventDefault(): void }): void => {
          e.preventDefault();
          if (node.handlers.open) ctx.dispatch(node, 'open', { url, kind }, true, path);
        };
        return (
          <li key={i}>
            <a
              href={href}
              rel="noopener noreferrer nofollow ugc"
              aria-label={buttons ? undefined : label}
              onClick={open}
              onAuxClick={open}
              className="wv-hit"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: size, minHeight: size, justifyContent: 'center', padding: buttons ? '0 16px' : 0, borderRadius: buttons ? 12 : size / 2, background: ctx.theme.color('surfaceAlt'), color: ctx.theme.color('onSurfaceAlt'), textDecoration: 'none', width: buttons ? '100%' : undefined }}
            >
              <Icon name={socialIcon(kind)} size={sizeStep(node.props.size, ctx.theme, 'icon')} />
              {buttons ? <span>{label}</span> : null}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function ProfileHeader(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const name = String(node.props.name ?? '');
  const avatar = node.props.avatar;
  const cover = node.props.cover;
  return (
    <section aria-label={name} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, textAlign: 'center' }} data-wv-key={path}>
      {isAssetValue(cover) ? <Picture ctx={ctx} asset={cover} alt="" decorative fit="cover" ratio={3} radius={14} eager /> : null}
      {isAssetValue(avatar) ? (
        <div style={{ width: 96, marginTop: isAssetValue(cover) ? -48 : 0, borderRadius: '50%', border: `3px solid ${ctx.theme.color('surface')}`, overflow: 'hidden' }}>
          <Picture ctx={ctx} asset={avatar} alt={name} decorative={false} fit="cover" ratio={1} eager />
        </div>
      ) : null}
      {createElement(ctx.hasH1 ? 'h2' : 'h1', { style: { ...ts(p, ctx.hasH1 ? 'h2' : 'h1', 'Heading'), display: 'flex', alignItems: 'center', gap: 6 } }, name, node.props.verified === true ? <Icon key="v" name="badge-check" size={22} color={ctx.theme.color('primary')} label={t('verified', ctx.uiLang)} /> : null)}
      {typeof node.props.handle === 'string' ? <span style={{ ...ts(p, 'body'), color: ctx.theme.color('muted') }}>@{node.props.handle}</span> : null}
      {typeof node.props.bio === 'string' ? <p style={ts(p, 'body')}>{node.props.bio}</p> : null}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>{renderChildren(node, ctx, path, 'row', 'actions')}</div>
    </section>
  );
}

export function StoryRing(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const size = sizeStep(node.props.size, ctx.theme, 'avatar');
  const src = node.props.src;
  return (
    <button type="button" className="wv-hit" aria-label={node.a11y?.label} onClick={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ borderRadius: '50%', padding: 3, background: `conic-gradient(${ctx.theme.color('accent')}, ${ctx.theme.color('primary')}, ${ctx.theme.color('accent')})`, flex: 'none', alignSelf: 'center' }} data-wv-key={path}>
      <span style={{ display: 'block', borderRadius: '50%', border: `2px solid ${ctx.theme.color('surface')}`, overflow: 'hidden', width: size, height: size, background: ctx.theme.color('surfaceAlt') }}>
        {isAssetValue(src) ? <Picture ctx={ctx} asset={src} alt="" decorative fit="cover" ratio={1} eager /> : null}
      </span>
    </button>
  );
}

function priceText(amount: number, currency: string, lang: 'ko' | 'en'): string {
  return formatNumber(minorUnitsToMajor(amount, currency), 'currency', currency, lang);
}

function Price({ p, amount, currency, compareAt, size }: { p: NodeProps; amount: number; currency: string; compareAt?: number | undefined; size?: RenderValue }): ReactNode {
  const { ctx } = p;
  const main = priceText(amount, currency, ctx.formatLang);
  const was = compareAt !== undefined ? priceText(compareAt, currency, ctx.formatLang) : undefined;
  const token = size === 'lg' || size === 'xl' || size === 'xxl' ? 'h3' : size === 'xs' || size === 'sm' ? 'bodySm' : 'label';
  const label = was ? `${main}, ${t('compareAt', ctx.uiLang)} ${was}` : main;
  return (
    <span role="text" aria-label={label} style={{ display: 'inline-flex', gap: 8, alignItems: 'baseline' }}>
      <span aria-hidden="true" style={{ ...ts(p, token), color: colorHex(p.node.props.color) }}>
        {main}
      </span>
      {was ? (
        <s aria-hidden="true" style={{ ...ts(p, 'caption'), color: ctx.theme.color('muted') }}>
          {was}
        </s>
      ) : null}
    </span>
  );
}

export function PriceTag(p: NodeProps): ReactNode {
  const { node } = p;
  return (
    <span data-wv-key={p.path}>
      <Price p={p} amount={typeof node.props.amount === 'number' ? node.props.amount : 0} currency={String(node.props.currency ?? 'KRW')} compareAt={typeof node.props.compareAt === 'number' ? node.props.compareAt : undefined} size={node.props.size} />
    </span>
  );
}

export function ProductCard(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const title = String(node.props.title ?? '');
  const img = node.props.image;
  const tap = node.handlers.tap ? { ...tapHandlers(node, ctx, path), className: 'wv-tap' } : {};
  return (
    <article aria-label={title} style={{ display: 'flex', flexDirection: 'column', gap: 8, borderRadius: 14, overflow: 'hidden', background: ctx.theme.color('surfaceRaised'), color: ctx.theme.color('onSurfaceRaised'), border: ctx.theme.highContrast ? `1px solid ${ctx.theme.color('outline')}` : undefined }} data-wv-key={path}>
      <div {...tap} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {isAssetValue(img) ? (
          <div style={{ position: 'relative' }}>
            <Picture ctx={ctx} asset={img} alt={typeof node.props.alt === 'string' ? node.props.alt : title} decorative={false} fit="cover" ratio={1} />
            {typeof node.props.badge === 'string' ? (
              <span style={{ position: 'absolute', top: 8, left: 8, padding: '2px 8px', borderRadius: 999, fontSize: 12, fontWeight: 600, background: ctx.theme.color('accent'), color: ctx.theme.color('onAccent') }}>{node.props.badge}</span>
            ) : null}
          </div>
        ) : null}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '0 12px' }}>
          <span style={ts(p, 'label')}>{title}</span>
          <Price p={p} amount={typeof node.props.price === 'number' ? node.props.price : 0} currency={String(node.props.currency ?? 'KRW')} compareAt={typeof node.props.compareAt === 'number' ? node.props.compareAt : undefined} />
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '0 12px 12px' }}>{renderChildren(node, ctx, path, 'column')}</div>
    </article>
  );
}

export function BuyButton(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  return <ButtonView p={p} label={String(node.props.label ?? t('addToCart', ctx.uiLang))} icon="shopping-bag" variant={node.props.variant} size="md" disabled={node.props.disabled === true} busy={node.props.busy === true} full onTap={() => ctx.dispatch(node, 'tap', {}, true, path)} />;
}

export function BookingButton(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  return <ButtonView p={p} label={String(node.props.label ?? t('book', ctx.uiLang))} icon="calendar" variant={node.props.variant} size="md" disabled={node.props.disabled === true} busy={node.props.busy === true} full={false} onTap={() => ctx.dispatch(node, 'tap', {}, true, path)} />;
}

export function ServiceItem(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const title = String(node.props.title ?? '');
  const dur = node.props.duration as { ms?: number } | undefined;
  const minutes = dur && typeof dur.ms === 'number' ? Math.round(dur.ms / 60000) : undefined;
  const durText = minutes !== undefined ? (ctx.uiLang === 'ko' ? `${minutes}분` : `${minutes} min`) : undefined;
  const tap = node.handlers.tap ? { ...tapHandlers(node, ctx, path), className: 'wv-tap' } : {};
  return (
    <div role="group" aria-label={[title, durText].filter(Boolean).join(', ')} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 16, borderRadius: 14, background: ctx.theme.color('surfaceRaised'), color: ctx.theme.color('onSurfaceRaised') }} data-wv-key={path}>
      <div {...tap} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline' }}>
        <span style={ts(p, 'label')}>{title}</span>
        {typeof node.props.price === 'number' ? <Price p={p} amount={node.props.price} currency={String(node.props.currency ?? 'KRW')} /> : null}
      </div>
      {durText ? <span style={{ ...ts(p, 'caption'), color: ctx.theme.color('muted') }}>{durText}</span> : null}
      {typeof node.props.description === 'string' ? <p style={ts(p, 'bodySm')}>{node.props.description}</p> : null}
      {renderChildren(node, ctx, path, 'column')}
    </div>
  );
}

export function Countdown(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const target = typeof node.props.target === 'number' ? node.props.target : null;
  const now = useTicker(ctx.now, 1000, target !== null && !ctx.inert);
  const ended = useRef(false);
  const fmt = (['dhms', 'hms', 'ms', 'days'] as const).find((f) => f === node.props.format) ?? 'dhms';
  const cd = target !== null ? countdownText(target, now, fmt, ctx.uiLang) : { text: '—', done: false, a11y: '' };
  const [minuteLabel, setMinuteLabel] = useState(cd.a11y);
  useEffect(() => {
    if (cd.done && !ended.current) {
      ended.current = true;
      if (node.handlers.end) ctx.dispatch(node, 'end', {}, false, path);
    }
  }, [cd.done, ctx, node, path]);
  const minute = Math.floor(now / 60000);
  useEffect(() => setMinuteLabel(cd.a11y), [minute]); // polite announcement once per minute
  const tone = toneColors(node.props.tone, ctx.theme);
  const label = typeof node.props.label === 'string' ? node.props.label : undefined;
  const text = cd.done && typeof node.props.endText === 'string' ? node.props.endText : cd.text;
  return (
    <div role="timer" aria-label={label} style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }} data-wv-key={path}>
      {label ? <span style={{ ...ts(p, 'caption'), color: ctx.theme.color('muted') }}>{label}</span> : null}
      <span aria-hidden="true" style={{ ...ts(p, 'h2', 'Heading'), fontVariantNumeric: 'tabular-nums', color: node.props.tone === 'neutral' ? undefined : tone.bg }}>
        {text}
      </span>
      <span className="wv-sr" aria-live="polite">
        {cd.done && typeof node.props.endText === 'string' ? node.props.endText : minuteLabel}
      </span>
    </div>
  );
}

export function Progress(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const v = typeof node.props.value === 'number' ? Math.min(1, Math.max(0, node.props.value)) : 0;
  const pct = Math.round(v * 100);
  const tone = node.props.tone === 'neutral' ? ctx.theme.color('primary') : toneColors(node.props.tone, ctx.theme).bg;
  const label = String(node.props.label ?? '');
  const show = node.props.showValue === true;
  if (node.props.shape === 'ring') {
    const r = 20;
    const c = 2 * Math.PI * r;
    return (
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ position: 'relative', width: 48, height: 48 }} data-wv-key={path}>
        <svg width={48} height={48} viewBox="0 0 48 48" aria-hidden="true">
          <circle cx={24} cy={24} r={r} fill="none" stroke={ctx.theme.color('divider')} strokeWidth={4} />
          <circle cx={24} cy={24} r={r} fill="none" stroke={tone} strokeWidth={4} strokeDasharray={c} strokeDashoffset={c * (1 - v)} transform="rotate(-90 24 24)" strokeLinecap="round" />
        </svg>
        {show ? <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11 }}>{pct}%</span> : null}
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }} data-wv-key={path}>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ flex: '1 1 auto', height: 8, borderRadius: 4, background: ctx.theme.color('divider'), overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: tone }} />
      </div>
      {show ? <span aria-hidden="true">{pct}%</span> : null}
    </div>
  );
}

export function Skeleton(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const shape = node.props.shape;
  const color = ctx.theme.color('surfaceAlt');
  const radius = isLengthValue(node.props.radius) ? node.props.radius.value : 6;
  const cls = ctx.appearance.reducedMotion ? undefined : 'wv-shimmer';
  if (shape === 'circle') return <div aria-hidden="true" className={cls} style={{ width: 48, height: 48, borderRadius: '50%', background: color }} data-wv-key={path} />;
  if (shape === 'rect') return <div aria-hidden="true" className={cls} style={{ width: '100%', height: 120, borderRadius: radius, background: color }} data-wv-key={path} />;
  const lines = typeof node.props.lines === 'number' ? Math.max(1, Math.min(20, node.props.lines)) : 3;
  return (
    <div aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-wv-key={path}>
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className={cls} style={{ height: 12, borderRadius: radius, background: color, width: i === lines - 1 ? '60%' : '100%' }} />
      ))}
    </div>
  );
}

export function EmptyState(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  if (node.props.boundary === true) return <BoundaryPlaceholder ctx={ctx} minHeight={ctx.heights.get(path)} />;
  const icon = typeof node.props.icon === 'string' ? node.props.icon : undefined;
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: 24, textAlign: 'center' }} data-wv-key={path}>
      {icon ? <Icon name={icon} size={40} color={ctx.theme.color('muted')} ctx={ctx} path={path} /> : null}
      <span style={ts(p, 'h4', 'Heading')}>{String(node.props.title ?? '')}</span>
      {typeof node.props.message === 'string' ? <span style={{ ...ts(p, 'body'), color: ctx.theme.color('muted') }}>{node.props.message}</span> : null}
      {renderChildren(node, ctx, path, 'column')}
    </div>
  );
}
