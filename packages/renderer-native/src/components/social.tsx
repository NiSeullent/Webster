/** Social, commerce and feedback components on React Native. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import type { RenderValue } from '@webster/wir';
import { colorHex, countdownText, effectiveTextSize, formatNumber, isAssetValue, isLengthValue, minorUnitsToMajor, reactionIcon, sizeStep, socialIcon, t, toneColors } from '@webster/runtime';
import { BoundaryPlaceholder, Icon, renderChildren, type NodeProps } from '../render.js';
import { ts } from './content.js';
import { Picture } from './media.js';
import { ButtonView } from './navigation.js';

export function FollowButton(p: NodeProps): ReactNode {
  const { node } = p;
  const following = node.props.following === true;
  const size = node.props.size === 'sm' || node.props.size === 'xs' ? 'sm' : node.props.size === 'lg' || node.props.size === 'xl' || node.props.size === 'xxl' ? 'lg' : 'md';
  return <ButtonView p={p} label={node.a11y?.label ?? ''} icon={following ? 'check' : 'plus'} variant={following ? 'secondary' : node.props.variant === 'secondary' ? 'secondary' : 'primary'} size={size} disabled={false} busy={node.props.busy === true} full={false} onTap={() => p.ctx.dispatch(node, 'tap', {}, true, p.path)} />;
}

export function ShareButton(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const label = typeof node.props.label === 'string' ? node.props.label : undefined;
  if (!label)
    return (
      <Pressable testID={path} accessibilityRole="button" accessibilityLabel={t('share', ctx.uiLang)} hitSlop={4} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: node.props.variant === 'ghost' ? 'transparent' : ctx.theme.color('secondary') }}>
        <Icon name="share" size={20} color={node.props.variant === 'ghost' ? ctx.theme.color('primary') : ctx.theme.color('onSecondary')} />
      </Pressable>
    );
  return <ButtonView p={p} label={label} icon="share" variant={node.props.variant} size="md" disabled={false} busy={false} full={false} onTap={() => ctx.dispatch(node, 'tap', {}, true, path)} />;
}

export function ReactionBar(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const kinds = Array.isArray(node.props.kinds) ? (node.props.kinds as RenderValue[]).filter((k): k is string => typeof k === 'string' && ['like', 'love', 'wow', 'fire', 'clap'].includes(k)) : [];
  const counts = (node.props.counts ?? {}) as Record<string, RenderValue>;
  const active = typeof node.props.active === 'string' ? node.props.active : null;
  return (
    <View testID={path} accessibilityRole="toolbar" style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 8 }}>
      {kinds.map((k) => {
        const n = typeof counts[k] === 'number' ? (counts[k] as number) : undefined;
        const on = active === k;
        const name = t(`reaction_${k}` as 'reaction_like', ctx.uiLang);
        const show = node.props.showCounts !== false && n !== undefined;
        const fg = on ? ctx.theme.color('onPrimary') : ctx.theme.color('onSurface');
        return (
          <Pressable
            key={k}
            testID={`${path}:${k}`}
            accessibilityRole="button"
            accessibilityLabel={show ? `${name}, ${formatNumber(n!, 'compact', 'KRW', ctx.formatLang)}` : name}
            accessibilityState={{ selected: on }}
            onPress={() => node.handlers.react && ctx.dispatch(node, 'react', { kind: k, active: !on }, true, path)}
            style={{ flexDirection: 'row', alignItems: 'center', columnGap: 6, minHeight: 40, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: on ? ctx.theme.color('primary') : ctx.theme.color('outline'), backgroundColor: on ? ctx.theme.color('primary') : 'transparent' }}
          >
            <Icon name={reactionIcon(k)} size={18} color={fg} />
            {show ? (
              <Text allowFontScaling={false} style={{ color: fg }}>
                {formatNumber(n!, 'compact', 'KRW', ctx.formatLang)}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function GuestbookWidget(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const [draft, setDraft] = useState('');
  const title = typeof node.props.title === 'string' ? node.props.title : t('guestbook', ctx.uiLang);
  const entries = Array.isArray(node.props.entries) ? (node.props.entries as Array<Record<string, RenderValue>>) : [];
  const busy = node.props.busy === true;
  const sign = (): void => {
    const m = draft.trim();
    if (!m || busy) return;
    ctx.dispatch(node, 'sign', { message: m }, true, path);
    setDraft('');
  };
  return (
    <View testID={path} accessibilityLabel={title} style={{ rowGap: 12, padding: 16, borderRadius: 14, backgroundColor: ctx.theme.color('surfaceRaised') }}>
      <Text allowFontScaling={false} accessibilityRole="header" style={ts(p, 'Heading', 'h4', {})}>
        {title}
      </Text>
      {entries.length ? (
        <View role="list" style={{ rowGap: 8 }}>
          {entries.map((e, i) => (
            <View key={i} role="listitem">
              <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'label', {}), color: ctx.theme.color('muted') }}>
                {String(e.author ?? '')}
              </Text>
              <Text allowFontScaling={false} style={ts(p, 'Text', 'body', {})}>
                {String(e.body ?? '')}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {node.props.allowSign !== false && node.handlers.sign ? (
        <View style={{ flexDirection: 'row', columnGap: 8 }}>
          <TextInput testID={`${path}:draft`} allowFontScaling={false} accessibilityLabel={t('guestbookSign', ctx.uiLang)} placeholder={t('guestbookPlaceholder', ctx.uiLang)} placeholderTextColor={ctx.theme.color('muted')} maxLength={500} value={draft} onChangeText={setDraft} onSubmitEditing={sign} style={{ flex: 1, minHeight: 44, borderWidth: 1, borderColor: ctx.theme.color('outline'), borderRadius: 8, paddingHorizontal: 12, color: ctx.theme.color('onSurface') }} />
          <Pressable testID={`${path}:sign`} accessibilityRole="button" accessibilityLabel={t('guestbookSend', ctx.uiLang)} accessibilityState={{ disabled: busy }} disabled={busy} onPress={sign} style={{ minHeight: 44, paddingHorizontal: 16, borderRadius: 8, backgroundColor: ctx.theme.color('primary'), justifyContent: 'center' }}>
            <Text allowFontScaling={false} style={{ color: ctx.theme.color('onPrimary') }}>
              {t('guestbookSend', ctx.uiLang)}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {node.handlers.tap ? (
        <Pressable testID={`${path}:open`} accessibilityRole="link" accessibilityLabel={t('guestbookOpen', ctx.uiLang)} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ minHeight: 44, justifyContent: 'center' }}>
          <Text allowFontScaling={false} style={{ color: ctx.theme.color('link') }}>
            {t('guestbookOpen', ctx.uiLang)}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function CommentsWidget(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  return (
    <Pressable testID={path} accessibilityRole="button" accessibilityLabel={node.a11y?.label} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ flexDirection: 'row', alignItems: 'center', columnGap: 8, minHeight: 44, paddingHorizontal: 14, borderRadius: 12, backgroundColor: ctx.theme.color('surfaceAlt'), alignSelf: 'flex-start' }}>
      <Icon name="message-circle" size={20} color={ctx.theme.color('onSurfaceAlt')} />
      <Text allowFontScaling={false} style={{ color: ctx.theme.color('onSurfaceAlt') }}>
        {node.a11y?.label}
      </Text>
    </Pressable>
  );
}

export function SocialLinks(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const links = Array.isArray(node.props.links) ? (node.props.links as Array<Record<string, RenderValue>>) : [];
  const buttons = node.props.style === 'buttons';
  const size = sizeStep(node.props.size, ctx.theme, 'control');
  const gap = isLengthValue(node.props.gap) ? node.props.gap.value : 8;
  return (
    <View testID={path} role="list" style={{ flexDirection: buttons ? 'column' : 'row', flexWrap: 'wrap', columnGap: gap, rowGap: gap }}>
      {links.map((l, i) => {
        const url = String(l.url ?? '');
        const kind = String(l.kind ?? 'web');
        const label = typeof l.label === 'string' ? l.label : kind;
        return (
          <Pressable key={i} testID={`${path}:${i}`} role="listitem" accessibilityRole="link" accessibilityLabel={label} onPress={() => node.handlers.open && ctx.dispatch(node, 'open', { url, kind }, true, path)} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', columnGap: 8, minWidth: size, minHeight: size, paddingHorizontal: buttons ? 16 : 0, borderRadius: buttons ? 12 : size / 2, backgroundColor: ctx.theme.color('surfaceAlt') }}>
            <Icon name={socialIcon(kind)} size={sizeStep(node.props.size, ctx.theme, 'icon')} color={ctx.theme.color('onSurfaceAlt')} />
            {buttons ? (
              <Text allowFontScaling={false} style={{ color: ctx.theme.color('onSurfaceAlt') }}>
                {label}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function ProfileHeader(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const name = String(node.props.name ?? '');
  const avatar = node.props.avatar;
  const cover = node.props.cover;
  return (
    <View testID={path} accessibilityLabel={name} style={{ alignItems: 'center', rowGap: 12 }}>
      {isAssetValue(cover) ? <Picture ctx={ctx} asset={cover} alt="" decorative fit="cover" ratio={3} radius={14} /> : null}
      {isAssetValue(avatar) ? (
        <View style={{ width: 96, marginTop: isAssetValue(cover) ? -48 : 0, borderRadius: 48, borderWidth: 3, borderColor: ctx.theme.color('surface'), overflow: 'hidden' }}>
          <Picture ctx={ctx} asset={avatar} alt={name} decorative={false} fit="cover" ratio={1} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: 6 }}>
        <Text allowFontScaling={false} accessibilityRole="header" aria-level={ctx.hasH1 ? 2 : 1} style={ts(p, 'Heading', ctx.hasH1 ? 'h2' : 'h1', {})}>
          {name}
        </Text>
        {node.props.verified === true ? <Icon name="badge-check" size={22} color={ctx.theme.color('primary')} label={t('verified', ctx.uiLang)} /> : null}
      </View>
      {typeof node.props.handle === 'string' ? (
        <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'body', {}), color: ctx.theme.color('muted') }}>
          @{node.props.handle}
        </Text>
      ) : null}
      {typeof node.props.bio === 'string' ? (
        <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'body', {}), textAlign: 'center' }}>
          {node.props.bio}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', columnGap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>{renderChildren(node, ctx, path, 'row', 'actions')}</View>
    </View>
  );
}

export function StoryRing(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const size = sizeStep(node.props.size, ctx.theme, 'avatar');
  const src = node.props.src;
  return (
    <Pressable testID={path} accessibilityRole="button" accessibilityLabel={node.a11y?.label} hitSlop={4} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ padding: 3, borderRadius: size, backgroundColor: ctx.theme.color('accent'), alignSelf: 'center' }}>
      <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', borderWidth: 2, borderColor: ctx.theme.color('surface'), backgroundColor: ctx.theme.color('surfaceAlt') }}>{isAssetValue(src) ? <Picture ctx={ctx} asset={src} alt="" decorative fit="cover" ratio={1} /> : null}</View>
    </Pressable>
  );
}

function Price({ p, amount, currency, compareAt, size }: { p: NodeProps; amount: number; currency: string; compareAt?: number | undefined; size?: RenderValue }): ReactNode {
  const { ctx } = p;
  const main = formatNumber(minorUnitsToMajor(amount, currency), 'currency', currency, ctx.formatLang);
  const was = compareAt !== undefined ? formatNumber(minorUnitsToMajor(compareAt, currency), 'currency', currency, ctx.formatLang) : undefined;
  const token = size === 'lg' || size === 'xl' || size === 'xxl' ? 'h3' : size === 'xs' || size === 'sm' ? 'bodySm' : 'label';
  return (
    <View accessible accessibilityRole="text" accessibilityLabel={was ? `${main}, ${t('compareAt', ctx.uiLang)} ${was}` : main} style={{ flexDirection: 'row', columnGap: 8, alignItems: 'baseline' }}>
      <Text allowFontScaling={false} style={{ ...ts(p, 'Text', token, {}), ...(colorHex(p.node.props.color) ? { color: colorHex(p.node.props.color) } : {}) }}>
        {main}
      </Text>
      {was ? (
        <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'caption', {}), color: ctx.theme.color('muted'), textDecorationLine: 'line-through' }}>
          {was}
        </Text>
      ) : null}
    </View>
  );
}

export function PriceTag(p: NodeProps): ReactNode {
  const { node } = p;
  return (
    <View testID={p.path}>
      <Price p={p} amount={typeof node.props.amount === 'number' ? node.props.amount : 0} currency={String(node.props.currency ?? 'KRW')} compareAt={typeof node.props.compareAt === 'number' ? node.props.compareAt : undefined} size={node.props.size} />
    </View>
  );
}

export function ProductCard(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const title = String(node.props.title ?? '');
  const img = node.props.image;
  const head = (
    <>
      {isAssetValue(img) ? (
        <View>
          <Picture ctx={ctx} asset={img} alt={typeof node.props.alt === 'string' ? node.props.alt : title} decorative={false} fit="cover" ratio={1} />
          {typeof node.props.badge === 'string' ? (
            <Text allowFontScaling={false} style={{ position: 'absolute', top: 8, left: 8, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, fontSize: effectiveTextSize(12, ctx.appearance.textScale), fontWeight: '600', backgroundColor: ctx.theme.color('accent'), color: ctx.theme.color('onAccent') }}>
              {node.props.badge}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View style={{ paddingHorizontal: 12, rowGap: 4 }}>
        <Text allowFontScaling={false} style={ts(p, 'Text', 'label', {})}>
          {title}
        </Text>
        <Price p={p} amount={typeof node.props.price === 'number' ? node.props.price : 0} currency={String(node.props.currency ?? 'KRW')} compareAt={typeof node.props.compareAt === 'number' ? node.props.compareAt : undefined} />
      </View>
    </>
  );
  return (
    <View testID={path} accessibilityLabel={title} style={{ rowGap: 8, borderRadius: 14, overflow: 'hidden', backgroundColor: ctx.theme.color('surfaceRaised'), ...(ctx.theme.highContrast ? { borderWidth: 1, borderColor: ctx.theme.color('outline') } : {}) }}>
      {node.handlers.tap ? (
        <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ rowGap: 8 }}>
          {head}
        </Pressable>
      ) : (
        <View style={{ rowGap: 8 }}>{head}</View>
      )}
      <View style={{ rowGap: 8, paddingHorizontal: 12, paddingBottom: 12 }}>{renderChildren(node, ctx, path, 'column')}</View>
    </View>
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
  return (
    <View testID={path} accessibilityLabel={[title, durText].filter(Boolean).join(', ')} style={{ rowGap: 6, padding: 16, borderRadius: 14, backgroundColor: ctx.theme.color('surfaceRaised') }}>
      <Pressable disabled={!node.handlers.tap} accessibilityRole={node.handlers.tap ? 'button' : undefined} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)} style={{ flexDirection: 'row', justifyContent: 'space-between', columnGap: 12 }}>
        <Text allowFontScaling={false} style={ts(p, 'Text', 'label', {})}>
          {title}
        </Text>
        {typeof node.props.price === 'number' ? <Price p={p} amount={node.props.price} currency={String(node.props.currency ?? 'KRW')} /> : null}
      </Pressable>
      {durText ? (
        <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'caption', {}), color: ctx.theme.color('muted') }}>
          {durText}
        </Text>
      ) : null}
      {typeof node.props.description === 'string' ? (
        <Text allowFontScaling={false} style={ts(p, 'Text', 'bodySm', {})}>
          {node.props.description}
        </Text>
      ) : null}
      {renderChildren(node, ctx, path, 'column')}
    </View>
  );
}

export function Countdown(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const target = typeof node.props.target === 'number' ? node.props.target : null;
  const [now, setNow] = useState(ctx.now());
  useEffect(() => {
    if (target === null || ctx.inert) return;
    const id = setInterval(() => setNow(ctx.now()), 1000);
    return () => clearInterval(id);
  }, [target, ctx]);
  const fmt = (['dhms', 'hms', 'ms', 'days'] as const).find((f) => f === node.props.format) ?? 'dhms';
  const cd = target !== null ? countdownText(target, now, fmt, ctx.uiLang) : { text: '—', done: false, a11y: '' };
  const ended = useRef(false);
  useEffect(() => {
    if (cd.done && !ended.current) {
      ended.current = true;
      if (node.handlers.end) ctx.dispatch(node, 'end', {}, false, path);
    }
  }, [cd.done, ctx, node, path]);
  const label = typeof node.props.label === 'string' ? node.props.label : undefined;
  const tone = toneColors(node.props.tone, ctx.theme);
  const text = cd.done && typeof node.props.endText === 'string' ? node.props.endText : cd.text;
  return (
    <View testID={path} accessible accessibilityRole="timer" accessibilityLabel={[label, cd.done && typeof node.props.endText === 'string' ? node.props.endText : cd.a11y].filter(Boolean).join(' ')} style={{ rowGap: 4 }}>
      {label ? (
        <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'caption', {}), color: ctx.theme.color('muted') }}>
          {label}
        </Text>
      ) : null}
      <Text allowFontScaling={false} style={{ ...ts(p, 'Heading', 'h2', {}), fontVariant: ['tabular-nums'], ...(node.props.tone === 'neutral' ? {} : { color: tone.bg }) }}>
        {text}
      </Text>
    </View>
  );
}

export function Progress(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const v = typeof node.props.value === 'number' ? Math.min(1, Math.max(0, node.props.value)) : 0;
  const pct = Math.round(v * 100);
  const tone = node.props.tone === 'neutral' ? ctx.theme.color('primary') : toneColors(node.props.tone, ctx.theme).bg;
  const a = { accessible: true, accessibilityRole: 'progressbar' as const, accessibilityLabel: String(node.props.label ?? ''), accessibilityValue: { min: 0, max: 100, now: pct } };
  if (node.props.shape === 'ring') {
    const r = 20;
    const c = 2 * Math.PI * r;
    return (
      <View testID={path} {...a} style={{ width: 48, height: 48 }}>
        <Svg width={48} height={48} viewBox="0 0 48 48">
          <Circle cx={24} cy={24} r={r} fill="none" stroke={ctx.theme.color('divider')} strokeWidth={4} />
          <Circle cx={24} cy={24} r={r} fill="none" stroke={tone} strokeWidth={4} strokeDasharray={`${c}`} strokeDashoffset={c * (1 - v)} transform="rotate(-90 24 24)" strokeLinecap="round" />
        </Svg>
      </View>
    );
  }
  return (
    <View testID={path} style={{ flexDirection: 'row', alignItems: 'center', columnGap: 8, alignSelf: 'stretch' }}>
      <View {...a} style={{ flex: 1, height: 8, borderRadius: 4, backgroundColor: ctx.theme.color('divider'), overflow: 'hidden' }}>
        <View style={{ width: `${pct}%`, height: 8, backgroundColor: tone }} />
      </View>
      {node.props.showValue === true ? (
        <Text allowFontScaling={false} accessible={false} style={{ color: ctx.theme.color('onSurface') }}>
          {pct}%
        </Text>
      ) : null}
    </View>
  );
}

export function Skeleton(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const color = ctx.theme.color('surfaceAlt');
  const radius = isLengthValue(node.props.radius) ? node.props.radius.value : 6;
  const hidden = { accessible: false, importantForAccessibility: 'no-hide-descendants' as const, accessibilityElementsHidden: true };
  if (node.props.shape === 'circle') return <View testID={path} {...hidden} style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: color }} />;
  if (node.props.shape === 'rect') return <View testID={path} {...hidden} style={{ alignSelf: 'stretch', height: 120, borderRadius: radius, backgroundColor: color }} />;
  const lines = typeof node.props.lines === 'number' ? Math.max(1, Math.min(20, node.props.lines)) : 3;
  return (
    <View testID={path} {...hidden} style={{ rowGap: 8 }}>
      {Array.from({ length: lines }, (_, i) => (
        <View key={i} style={{ height: 12, borderRadius: radius, backgroundColor: color, width: i === lines - 1 ? '60%' : '100%' }} />
      ))}
    </View>
  );
}

export function EmptyState(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  if (node.props.boundary === true) return <BoundaryPlaceholder ctx={ctx} />;
  const icon = typeof node.props.icon === 'string' ? node.props.icon : undefined;
  return (
    <View testID={path} accessibilityLiveRegion="polite" accessibilityLabel={node.a11y?.label} style={{ alignItems: 'center', rowGap: 8, padding: 24 }}>
      {icon ? <Icon name={icon} size={40} color={ctx.theme.color('muted')} ctx={ctx} path={path} /> : null}
      <Text allowFontScaling={false} style={{ ...ts(p, 'Heading', 'h4', {}), textAlign: 'center' }}>
        {String(node.props.title ?? '')}
      </Text>
      {typeof node.props.message === 'string' ? (
        <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'body', {}), color: ctx.theme.color('muted'), textAlign: 'center' }}>
          {node.props.message}
        </Text>
      ) : null}
      {renderChildren(node, ctx, path, 'column')}
    </View>
  );
}
