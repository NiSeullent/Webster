/** Navigation components on React Native. Native renderers never open URLs directly (R-10.7). */
import { useEffect, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View, type ViewStyle } from 'react-native';
import { buttonHeight, colorHex, effectiveTextSize, isLengthValue, sizeStep, t, textStyle as wvTextStyle, variantColors } from '@webster/runtime';
import { useNestedScroll } from '../gesture.js';
import { Icon, childPath, renderChildren, renderInline, type NodeProps } from '../render.js';
import { hitSlopFor, textStyle } from '../styles.js';
import { ts } from './content.js';

export function Link(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const color = colorHex(node.props.color) ?? ctx.theme.color('link');
  const underline = node.props.underline !== false || ctx.theme.highContrast;
  return (
    <Text testID={path} allowFontScaling={false} accessibilityRole="link" onPress={() => node.handlers.tap && ctx.dispatch(node, 'tap', {}, true, path)} style={{ ...ts(p, 'Text'), color, textDecorationLine: underline ? 'underline' : 'none' }}>
      {renderInline(node)}
    </Text>
  );
}

export function ButtonView({ p, label, icon, variant, size, disabled, busy, full, onTap }: { p: NodeProps; label: string; icon?: string | undefined; variant: unknown; size: unknown; disabled: boolean; busy: boolean; full: boolean; onTap: () => void }): ReactNode {
  const { node, ctx, path } = p;
  const colors = variantColors(variant as never, ctx.theme);
  const h = buttonHeight(size as never, ctx.theme);
  const label$ = textStyle(wvTextStyle('Button', node.props, ctx.theme, ctx.appearance), ctx.scopeFont);
  const style: ViewStyle = {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    columnGap: 8,
    minHeight: h,
    paddingHorizontal: size === 'sm' ? 14 : 20,
    borderRadius: Math.min(ctx.theme.px('radius.md') || 12, h / 2),
    backgroundColor: colors.bg,
    opacity: disabled ? ctx.theme.number('opacity.disabled') || 0.38 : 1,
    alignSelf: full ? 'stretch' : 'flex-start',
    ...(colors.border ? { borderWidth: 1, borderColor: colors.border } : {}),
  };
  return (
    <Pressable
      testID={path}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      hitSlop={hitSlopFor(80, h)}
      delayLongPress={500}
      onPress={onTap}
      {...(node.handlers.longpress ? { onLongPress: () => ctx.dispatch(node, 'longpress', {}, true, path) } : {})}
      style={style}
    >
      {busy ? <ActivityIndicator size="small" color={colors.fg} /> : icon ? <Icon name={icon} size={18} color={colors.fg} ctx={ctx} path={path} /> : null}
      <Text allowFontScaling={false} style={{ ...label$, color: colors.fg }}>
        {label}
      </Text>
    </Pressable>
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
  return (
    <Pressable
      testID={path}
      accessibilityRole="button"
      accessibilityLabel={String(node.props.label ?? '')}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={hitSlopFor(box, box)}
      onPress={() => node.handlers.tap && ctx.dispatch(node, 'tap', {}, true, path)}
      {...(node.handlers.longpress ? { onLongPress: () => ctx.dispatch(node, 'longpress', {}, true, path) } : {})}
      style={{ width: box, height: box, borderRadius: box / 2, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.38 : 1 }}
    >
      <Icon name={String(node.props.icon ?? '')} size={sizeStep(node.props.size, ctx.theme, 'icon')} color={colors.fg} ctx={ctx} path={path} />
    </Pressable>
  );
}

export function Tabs(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const tabs = node.children.filter((c) => c.type === 'Tab');
  const selected = typeof node.props.selected === 'number' ? node.props.selected : 0;
  const pill = node.props.variant === 'pill';
  const sel = tabs[selected];
  const strip = useNestedScroll(ctx, true);
  return (
    <View testID={path} style={{ rowGap: 12 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" contentContainerStyle={{ columnGap: pill ? 8 : 0 }} {...strip}>
        {tabs.map((tab, i) => {
          const isSel = i === selected;
          return (
            <Pressable
              key={tab.key}
              testID={childPath(path, tab.key)}
              accessibilityRole="tab"
              accessibilityLabel={String(tab.props.label ?? '')}
              accessibilityState={{ selected: isSel }}
              onPress={() => node.handlers.change && i !== selected && ctx.dispatch(node, 'change', { index: i }, true, path)}
              style={{ minHeight: 44, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', columnGap: 6, borderRadius: pill ? 999 : 0, backgroundColor: pill && isSel ? ctx.theme.color('primary') : 'transparent', borderBottomWidth: pill ? 0 : 2, borderBottomColor: isSel ? ctx.theme.color('primary') : 'transparent' }}
            >
              {typeof tab.props.icon === 'string' ? <Icon name={tab.props.icon} size={16} color={isSel ? (pill ? ctx.theme.color('onPrimary') : ctx.theme.color('primary')) : ctx.theme.color('muted')} /> : null}
              <Text allowFontScaling={false} style={{ ...ts(p, 'Tab', 'label', {}), color: isSel ? (pill ? ctx.theme.color('onPrimary') : ctx.theme.color('primary')) : ctx.theme.color('muted') }}>
                {String(tab.props.label ?? '')}
              </Text>
              {typeof tab.props.badge === 'string' ? (
                <Text allowFontScaling={false} style={{ fontSize: effectiveTextSize(11, ctx.appearance.textScale), paddingHorizontal: 6, borderRadius: 999, backgroundColor: ctx.theme.color('accent'), color: ctx.theme.color('onAccent') }}>
                  {tab.props.badge}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
      {sel ? <View accessibilityLabel={String(sel.props.label ?? '')}>{renderChildren(sel, ctx, childPath(path, sel.key), 'column')}</View> : null}
    </View>
  );
}

export function Tab(p: NodeProps): ReactNode {
  return <View testID={p.path}>{renderChildren(p.node, p.ctx, p.path, 'column')}</View>;
}

export function Accordion(p: NodeProps): ReactNode {
  const gap = isLengthValue(p.node.props.gap) ? p.node.props.gap.value : 0;
  return (
    <View testID={p.path} style={{ rowGap: gap }}>
      {renderChildren(p.node, p.ctx, p.path, 'column')}
    </View>
  );
}

export function AccordionItem(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const open = node.props.open === true;
  return (
    <View testID={path} style={{ borderBottomWidth: 1, borderBottomColor: ctx.theme.color('divider') }}>
      <Pressable accessibilityRole="button" accessibilityLabel={String(node.props.title ?? '')} accessibilityState={{ expanded: open }} onPress={() => node.handlers.toggle && ctx.dispatch(node, 'toggle', { open: !open }, true, path)} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text allowFontScaling={false} style={ts(p, 'Text', 'label', {})}>
          {String(node.props.title ?? '')}
        </Text>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={20} color={ctx.theme.color('onSurface')} />
      </Pressable>
      {open ? <View style={{ paddingBottom: 12 }}>{renderChildren(node, ctx, path, 'column')}</View> : null}
    </View>
  );
}

/** Bottom sheet inside the canvas (never an app-level Modal): rendered as an overlay by WebsterPage. */
export function Sheet(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const open = node.props.open === true;
  const title = String(node.props.title ?? '');
  const close = (): void => {
    if (node.handlers.close) ctx.dispatch(node, 'close', {}, true, path);
  };
  const detent = node.props.detent === 'half' ? ctx.canvas.height * 0.5 : node.props.detent === 'full' ? ctx.canvas.height : undefined;
  const body = useNestedScroll(ctx, false);
  useEffect(() => {
    if (!open) {
      ctx.setOverlay(path, null);
      return;
    }
    ctx.setOverlay(
      path,
      <View testID={`${path}:sheet`} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'flex-end' }}>
        <Pressable accessible={false} importantForAccessibility="no" onPress={close} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: ctx.theme.color('overlay') }} />
        <View accessibilityViewIsModal accessibilityLabel={title} style={{ backgroundColor: ctx.theme.color('surfaceRaised'), borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, rowGap: 12, maxHeight: ctx.canvas.height * 0.92, ...(detent ? { height: detent } : {}) }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text allowFontScaling={false} accessibilityRole="header" style={ts(p, 'Heading', undefined, { level: 3 })}>
              {title}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('close', ctx.uiLang)} hitSlop={8} onPress={close} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="x" size={22} color={ctx.theme.color('onSurfaceRaised')} />
            </Pressable>
          </View>
          <ScrollView nestedScrollEnabled bounces={false} overScrollMode="never" scrollEventThrottle={16} {...body}>
            {renderChildren(node, ctx, path, 'column', null)}
          </ScrollView>
        </View>
      </View>,
    );
    return () => ctx.setOverlay(path, null);
  }, [open, node, ctx, path]);
  return (
    <Pressable testID={path} accessible={false} onPress={() => !open && node.handlers.open && ctx.dispatch(node, 'open', {}, true, path)}>
      {renderChildren(node, ctx, path, 'column', 'trigger')}
    </Pressable>
  );
}

export function PageIndicator(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const i = typeof node.props.pageIndex === 'number' ? node.props.pageIndex : 0;
  const n = typeof node.props.pageCount === 'number' ? node.props.pageCount : 1;
  const color = colorHex(node.props.color) ?? ctx.theme.color('onSurface');
  const label = node.a11y?.label ?? '';
  if (node.props.style === 'count')
    return (
      <Text testID={path} allowFontScaling={false} accessibilityLabel={label} style={{ color }}>
        {`${i + 1} / ${n}`}
      </Text>
    );
  if (node.props.style === 'bar')
    return (
      <View testID={path} accessible accessibilityRole="progressbar" accessibilityLabel={label} style={{ height: 4, borderRadius: 2, backgroundColor: `${color.slice(0, 7)}33`, overflow: 'hidden', alignSelf: 'stretch' }}>
        <View style={{ width: `${((i + 1) / Math.max(1, n)) * 100}%`, height: '100%', backgroundColor: color }} />
      </View>
    );
  return (
    <View testID={path} accessible accessibilityRole="text" accessibilityLabel={label} style={{ flexDirection: 'row', columnGap: 6, alignSelf: 'center' }}>
      {Array.from({ length: Math.min(n, 30) }, (_, k) => (
        <View key={k} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, opacity: k === i ? 1 : 0.35 }} />
      ))}
    </View>
  );
}

export function NextHint(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  if (node.props.hidden === true) return null;
  const color = colorHex(node.props.color) ?? ctx.theme.color('muted');
  const label = String(node.props.label ?? t('next', ctx.uiLang));
  return (
    <Pressable testID={path} accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={() => node.handlers.tap && ctx.dispatch(node, 'tap', {}, true, path)} style={{ alignItems: 'center', alignSelf: 'center', minHeight: 44, minWidth: 44 }}>
      <Icon name="chevron-up" size={22} color={color} />
      <Text allowFontScaling={false} style={{ fontSize: effectiveTextSize(13, ctx.appearance.textScale), color }}>
        {label}
      </Text>
    </Pressable>
  );
}
