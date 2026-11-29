/** Content components on React Native. */
import type { ReactNode } from 'react';
import { Pressable, Text as RNText, View } from 'react-native';
import type { RenderValue } from '@webster/wir';
import { colorHex, isLengthValue, textStyle as wvTextStyle, toneColors, type RichBlock, type RichInline } from '@webster/runtime';
import { nativeA11y } from '../a11y.js';
import { Icon as IconSvg, renderChildren, renderInline, type NodeProps } from '../render.js';
import { textStyle, type MTextStyle } from '../styles.js';

export function ts(p: NodeProps, type = p.node.type, token?: string, props: Readonly<Record<string, RenderValue>> = p.node.props): MTextStyle {
  const st = textStyle(wvTextStyle(type, props, p.ctx.theme, p.ctx.appearance, token), p.ctx.scopeFont);
  if (!st.color) st.color = p.ctx.theme.color('onSurface');
  return st;
}

function lines(p: NodeProps): number | undefined {
  return typeof p.node.props.maxLines === 'number' && p.node.props.maxLines >= 1 ? Math.floor(p.node.props.maxLines) : undefined;
}

export function Text(p: NodeProps): ReactNode {
  const style = ts(p);
  if (p.node.props.variant === 'caption' && !colorHex(p.node.props.color)) style.color = p.ctx.theme.color('muted');
  return (
    <RNText testID={p.path} allowFontScaling={false} selectable={p.node.props.selectable === true} numberOfLines={lines(p)} style={style} accessibilityRole="text">
      {renderInline(p.node)}
    </RNText>
  );
}

export function Heading(p: NodeProps): ReactNode {
  return (
    <RNText testID={p.path} allowFontScaling={false} numberOfLines={lines(p)} style={ts(p)} {...nativeA11y(p.node.a11y)}>
      {renderInline(p.node)}
    </RNText>
  );
}

function inline(nodes: readonly RichInline[], p: NodeProps, linkColor: string): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return n.v;
      case 'b':
        return (
          <RNText key={i} allowFontScaling={false} style={{ fontWeight: '700' }}>
            {inline(n.c, p, linkColor)}
          </RNText>
        );
      case 'i':
        return (
          <RNText key={i} allowFontScaling={false} style={{ fontStyle: 'italic' }}>
            {inline(n.c, p, linkColor)}
          </RNText>
        );
      case 'code':
        return (
          <RNText key={i} allowFontScaling={false} style={{ fontFamily: 'monospace' }}>
            {n.v}
          </RNText>
        );
      case 'link':
        return (
          <RNText key={i} allowFontScaling={false} accessibilityRole="link" style={{ color: linkColor, textDecorationLine: 'underline' }} onPress={() => p.node.handlers.link && p.ctx.dispatch(p.node, 'link', { url: n.url }, true, p.path)}>
            {inline(n.c, p, linkColor)}
          </RNText>
        );
    }
  });
}

export function RichText(p: NodeProps): ReactNode {
  const base = ts(p, 'Text');
  const ast = (Array.isArray(p.node.props.ast) ? p.node.props.ast : []) as unknown as RichBlock[];
  const linkColor = colorHex(p.node.props.linkColor) ?? p.ctx.theme.color('link');
  return (
    <View testID={p.path} style={{ rowGap: Math.round((base.fontSize ?? 16) * 0.75) }}>
      {ast.map((b, i) => {
        switch (b.t) {
          case 'p':
            return (
              <RNText key={i} allowFontScaling={false} style={base}>
                {inline(b.c, p, linkColor)}
              </RNText>
            );
          case 'h':
            return (
              <RNText key={i} allowFontScaling={false} accessibilityRole="header" style={ts(p, 'Heading', b.level === 2 ? 'h3' : 'h4')}>
                {inline(b.c, p, linkColor)}
              </RNText>
            );
          case 'ul':
          case 'ol':
            return (
              <View key={i} role="list">
                {b.items.map((it, j) => (
                  <RNText key={j} role="listitem" allowFontScaling={false} style={base}>
                    {b.t === 'ol' ? `${j + 1}. ` : '• '}
                    {inline(it, p, linkColor)}
                  </RNText>
                ))}
              </View>
            );
          case 'quote':
            return (
              <View key={i} style={{ borderLeftWidth: 3, borderLeftColor: p.ctx.theme.color('divider'), paddingLeft: 12 }}>
                <RNText allowFontScaling={false} style={base}>
                  {inline(b.c, p, linkColor)}
                </RNText>
              </View>
            );
          default:
            return null;
        }
      })}
    </View>
  );
}

export function Quote(p: NodeProps): ReactNode {
  const cite = typeof p.node.props.cite === 'string' ? p.node.props.cite : undefined;
  return (
    <View testID={p.path} style={{ borderLeftWidth: 3, borderLeftColor: p.ctx.theme.color('accent'), paddingLeft: 16 }} accessibilityRole="text" {...(cite ? { accessibilityHint: cite } : {})}>
      <RNText allowFontScaling={false} numberOfLines={lines(p)} style={ts(p)}>
        {renderInline(p.node)}
      </RNText>
      {cite ? (
        <RNText allowFontScaling={false} style={{ ...ts(p, 'Text', 'caption'), color: p.ctx.theme.color('muted'), marginTop: 6 }}>
          — {cite}
        </RNText>
      ) : null}
    </View>
  );
}

export function Stat(p: NodeProps): ReactNode {
  const { node, ctx } = p;
  const tone = toneColors(node.props.tone, ctx.theme);
  const align = wvTextStyle('Stat', node.props, ctx.theme, ctx.appearance).align;
  return (
    <View testID={p.path} accessible accessibilityRole="text" accessibilityLabel={node.a11y?.label} style={{ alignItems: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start' }}>
      <RNText allowFontScaling={false} style={ts(p, 'Stat', 'h2')}>
        {String(node.props.value ?? '')}
      </RNText>
      <RNText allowFontScaling={false} style={{ ...ts(p, 'Text', 'label'), color: ctx.theme.color('muted') }}>
        {String(node.props.label ?? '')}
      </RNText>
      {typeof node.props.delta === 'string' ? (
        <RNText allowFontScaling={false} style={{ ...ts(p, 'Text', 'caption'), color: node.props.tone === 'neutral' ? ctx.theme.color('muted') : tone.bg }}>
          {node.props.delta}
        </RNText>
      ) : null}
    </View>
  );
}

export function List(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const ordered = node.props.ordered === true || node.props.marker === 'number';
  const marker = String(node.props.marker ?? 'bullet');
  const gap = isLengthValue(node.props.gap) ? node.props.gap.value : 0;
  const items = node.children.filter((c) => c.type === 'ListItem');
  return (
    <View testID={path} role="list" style={{ rowGap: gap }}>
      {renderChildren(node, ctx, path, 'column').map((c, i) => (
        <View key={items[i]?.key ?? i} style={{ flexDirection: 'row', columnGap: 8 }}>
          {marker !== 'none' ? (
            <RNText allowFontScaling={false} accessible={false} style={ts(p, 'Text', 'body')}>
              {ordered ? `${i + 1}.` : marker === 'check' ? '✓' : '•'}
            </RNText>
          ) : null}
          <View style={{ flex: 1 }}>{c}</View>
        </View>
      ))}
    </View>
  );
}

export function ListItem(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const icon = typeof node.props.icon === 'string' ? node.props.icon : undefined;
  const trailing = typeof node.props.trailing === 'string' ? node.props.trailing : undefined;
  const content = (
    <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: 12, minHeight: node.handlers.tap ? 44 : undefined }}>
      {icon ? <IconSvg name={icon} size={20} ctx={ctx} path={path} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>{renderChildren(node, ctx, path, 'column')}</View>
      {trailing ? (
        <RNText allowFontScaling={false} style={{ ...ts(p, 'Text', 'body'), color: ctx.theme.color('muted') }}>
          {trailing}
        </RNText>
      ) : null}
    </View>
  );
  if (node.handlers.tap)
    return (
      <Pressable testID={path} role="listitem" accessibilityRole="button" accessibilityLabel={node.a11y?.label} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)}>
        {content}
      </Pressable>
    );
  return (
    <View testID={path} role="listitem">
      {content}
    </View>
  );
}

export function Timeline(p: NodeProps): ReactNode {
  const gap = isLengthValue(p.node.props.gap) ? p.node.props.gap.value : 16;
  return (
    <View testID={p.path} role="list" style={{ rowGap: gap }}>
      {renderChildren(p.node, p.ctx, p.path, 'column')}
    </View>
  );
}

export function TimelineItem(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const tone = toneColors(node.props.tone, ctx.theme);
  const icon = typeof node.props.icon === 'string' ? node.props.icon : undefined;
  return (
    <View testID={path} role="listitem" accessibilityLabel={node.a11y?.label} style={{ flexDirection: 'row', columnGap: 12 }}>
      <View accessible={false} style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: node.props.tone === 'neutral' ? ctx.theme.color('primary') : tone.bg, alignItems: 'center', justifyContent: 'center' }}>
        {icon ? <IconSvg name={icon} size={14} color={node.props.tone === 'neutral' ? ctx.theme.color('onPrimary') : tone.fg} ctx={ctx} path={path} /> : null}
      </View>
      <View style={{ flex: 1, rowGap: 4 }}>
        {typeof node.props.date === 'string' ? (
          <RNText allowFontScaling={false} style={{ ...ts(p, 'Text', 'caption'), color: ctx.theme.color('muted') }}>
            {node.props.date}
          </RNText>
        ) : null}
        <RNText allowFontScaling={false} style={ts(p, 'Text', 'label')}>
          {String(node.props.title ?? '')}
        </RNText>
        {renderChildren(node, ctx, path, 'column')}
      </View>
    </View>
  );
}

function chip(p: NodeProps, tone: RenderValue | undefined, variant: string, selected = false): { box: object; text: MTextStyle } {
  const t = toneColors(tone, p.ctx.theme);
  const text = ts(p, 'Badge', 'label');
  const box = { flexDirection: 'row' as const, alignItems: 'center' as const, columnGap: 6, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, alignSelf: 'flex-start' as const };
  if (variant === 'solid' || selected) {
    const bg = tone === 'neutral' && selected ? p.ctx.theme.color('primary') : t.bg;
    return { box: { ...box, backgroundColor: bg }, text: { ...text, color: tone === 'neutral' && selected ? p.ctx.theme.color('onPrimary') : t.fg } };
  }
  if (variant === 'outline') return { box: { ...box, borderWidth: 1, borderColor: tone === 'neutral' ? p.ctx.theme.color('outline') : t.bg }, text: { ...text, color: tone === 'neutral' ? p.ctx.theme.color('onSurface') : t.bg } };
  return { box: { ...box, backgroundColor: t.soft }, text: { ...text, color: tone === 'neutral' ? p.ctx.theme.color('onSurfaceAlt') : p.ctx.theme.color('onSurface') } };
}

export function Badge(p: NodeProps): ReactNode {
  const c = chip(p, p.node.props.tone, String(p.node.props.variant ?? 'soft'));
  return (
    <View testID={p.path} style={c.box}>
      <RNText allowFontScaling={false} style={c.text} accessibilityRole="text">
        {renderInline(p.node)}
      </RNText>
    </View>
  );
}

export function Tag(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const toggle = node.props.toggle === true;
  const selected = node.props.selected === true;
  const icon = typeof node.props.icon === 'string' ? node.props.icon : undefined;
  const c = chip(p, node.props.tone, 'outline', selected);
  const content = (
    <>
      {icon ? <IconSvg name={icon} size={14} color={c.text.color as string} /> : null}
      <RNText allowFontScaling={false} style={c.text}>
        {renderInline(node)}
      </RNText>
    </>
  );
  if (toggle || node.handlers.tap) {
    return (
      <Pressable
        testID={path}
        accessibilityRole="button"
        accessibilityState={toggle ? { selected } : undefined}
        hitSlop={8}
        style={{ ...c.box, minHeight: 32 }}
        onPress={() => {
          if (toggle && node.handlers.change) ctx.dispatch(node, 'change', { value: !selected }, true, path);
          if (node.handlers.tap) ctx.dispatch(node, 'tap', {}, true, path);
        }}
      >
        {content}
      </Pressable>
    );
  }
  return (
    <View testID={path} style={c.box}>
      {content}
    </View>
  );
}

export function IconNode(p: NodeProps): ReactNode {
  const size = isLengthValue(p.node.props.size) ? p.node.props.size.value : 24;
  const label = typeof p.node.props.label === 'string' ? p.node.props.label : undefined;
  return (
    <View testID={p.path}>
      <IconSvg name={String(p.node.props.name ?? '')} size={size} color={colorHex(p.node.props.color)} label={label} ctx={p.ctx} path={p.path} />
    </View>
  );
}
