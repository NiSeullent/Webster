/** Layout components on React Native. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Image as RNImage, Pressable, ScrollView, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { boxStyle, colorHex, dim, gridColumns, isAssetValue, isLengthValue, sectionGrowChild } from '@webster/runtime';
import { nativeA11y } from '../a11y.js';
import { NodeView, childPath, renderChildren, type NodeProps } from '../render.js';
import { boxViewStyle, dimValue, type ParentDir } from '../styles.js';
import { useNestedScroll } from '../gesture.js';

function Background({ p }: { p: NodeProps }): ReactNode {
  const bi = p.node.props.backgroundImage;
  if (!isAssetValue(bi)) return null;
  return <RNImage accessible={false} source={{ uri: p.ctx.assetUrl(bi, { width: 1080, dpr: p.ctx.dpr, fit: 'cover', format: 'auto' }) }} resizeMode="cover" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />;
}

/** Pressable wrapper with long press (≥ 500 ms) for tappable containers. */
function Tappable({ p, style, children, label }: { p: NodeProps; style: ViewStyle; children: ReactNode; label?: string | undefined }): ReactNode {
  const { node, ctx, path } = p;
  return (
    <Pressable
      testID={path}
      accessibilityRole="button"
      accessibilityLabel={label ?? node.a11y?.label}
      hitSlop={8}
      delayLongPress={500}
      onPress={() => ctx.dispatch(node, 'tap', {}, true, path)}
      {...(node.handlers.longpress ? { onLongPress: () => ctx.dispatch(node, 'longpress', {}, true, path) } : {})}
      style={style}
    >
      {children}
    </Pressable>
  );
}

export function Section(p: NodeProps): ReactNode {
  const { node, ctx, path, top } = p;
  const bs = boxStyle('Section', node.props, ctx.theme);
  const style = boxViewStyle(bs, 'column', ctx);
  const fill = node.props.fill === 'viewport';
  const grow = sectionGrowChild(node);
  if (fill) style.minHeight = ctx.canvas.height;
  const add = (v: unknown, inset: number): number => (typeof v === 'number' ? v : 0) + inset;
  style.paddingLeft = add(style.paddingLeft, ctx.insets.left);
  style.paddingRight = add(style.paddingRight, ctx.insets.right);
  if (top?.index === 0 || fill) style.paddingTop = add(style.paddingTop, ctx.insets.top);
  if ((top && top.index === top.count - 1) || fill) style.paddingBottom = add(style.paddingBottom, ctx.insets.bottom);
  style.alignSelf = 'stretch';
  // appear: a mounted, non-inert page's sections appear on layout (scroll position is owned by the viewport engine).
  const appeared = useRef(false);
  // Top-level Sections are the page's scroll anchors (viewport.md V-9.2): their y is relative to the page content.
  const anchorCtx = useRef(ctx);
  anchorCtx.current = ctx;
  const isAnchor = top !== undefined;
  useEffect(() => (isAnchor ? () => anchorCtx.current.reportAnchor(path, null) : undefined), [isAnchor, path]);
  const onLayout = (e?: LayoutChangeEvent): void => {
    const l = e?.nativeEvent?.layout;
    if (isAnchor && l) ctx.reportAnchor(path, l.y, l.height);
    if (!appeared.current && !ctx.inert && node.handlers.appear) {
      appeared.current = true;
      ctx.dispatch(node, 'appear', {}, false, path);
    }
  };
  return (
    <View testID={path} onLayout={onLayout} style={style} {...nativeA11y(node.a11y)}>
      <Background p={p} />
      {grow ? <NodeView key={grow} node={node.children.find((c) => c.key === grow)!} ctx={ctx} path={childPath(path, grow)} parentDir="column" grow /> : renderChildren(node, ctx, path, 'column')}
    </View>
  );
}

function Container({ p, type, dir }: { p: NodeProps; type: string; dir: ParentDir }): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const bs = boxStyle(type, node.props, ctx.theme);
  const style = boxViewStyle(bs, parentDir, ctx);
  if (p.grow) style.flexGrow = 1; // ADR-0841: fills the fill-viewport Section (basis auto: never shorter than its content)
  const kids = renderChildren(node, ctx, path, bs.layered ? 'layer' : dir, null);
  const content = bs.layered
    ? kids.map((k, i) => (
        <View key={i} pointerEvents="box-none" style={{ position: i === 0 ? 'relative' : 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: bs.align, justifyContent: bs.justify }}>
          {k}
        </View>
      ))
    : kids;
  if (node.handlers.tap)
    return (
      <Tappable p={p} style={style}>
        <Background p={p} />
        {content}
      </Tappable>
    );
  return (
    <View testID={path} style={style} {...nativeA11y(node.a11y?.role === 'none' ? undefined : node.a11y)}>
      <Background p={p} />
      {content}
    </View>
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
  return <Container p={p} type="Layer" dir="column" />;
}

/** Grid: flex-wrap rows computed from the measured width (components.md platforms note). */
export function Grid(p: NodeProps): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const bs = boxStyle('Grid', node.props, ctx.theme);
  const [width, setWidth] = useState(ctx.canvas.width);
  const cols = typeof node.props.columns === 'number' ? Math.max(1, Math.min(12, Math.round(node.props.columns))) : 2;
  const gap = isLengthValue(node.props.gap) ? node.props.gap.value : 0;
  const rowGap = isLengthValue(node.props.rowGap) ? node.props.rowGap.value : gap;
  const min = isLengthValue(node.props.minColumnWidth) ? (dimValue(dim(node.props.minColumnWidth), ctx) as number) : undefined;
  const n = min ? Math.min(cols, gridColumns(width, min, gap, cols)) : cols;
  const itemW = n > 0 ? (width - gap * (n - 1)) / n : width;
  const style: ViewStyle = { ...boxViewStyle(bs, parentDir, ctx), flexDirection: 'row', flexWrap: 'wrap', columnGap: gap, rowGap };
  if (p.grow) Object.assign(style, { flexGrow: 1 });
  return (
    <View testID={path} style={style} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width - (Number(style.paddingLeft) || 0) - (Number(style.paddingRight) || 0))}>
      {renderChildren(node, ctx, path, 'column').map((c, i) => (
        <View key={i} style={{ width: Math.max(0, Math.floor(itemW * 100) / 100) }}>
          {c}
        </View>
      ))}
    </View>
  );
}

export function Spacer(p: NodeProps): ReactNode {
  const size = p.node.props.size;
  const s: ViewStyle = isLengthValue(size) ? (p.parentDir === 'row' ? { width: size.value } : { height: size.value }) : { flexGrow: 1 };
  return <View testID={p.path} accessible={false} importantForAccessibility="no" style={s} />;
}

export function Divider(p: NodeProps): ReactNode {
  const { node, ctx } = p;
  const vertical = node.props.orientation === 'vertical';
  const th = isLengthValue(node.props.thickness) ? node.props.thickness.value : 1;
  const inset = isLengthValue(node.props.inset) ? node.props.inset.value : 0;
  const color = colorHex(node.props.color) ?? ctx.theme.color('divider');
  const s: ViewStyle = vertical ? { width: th, alignSelf: 'stretch', backgroundColor: color, marginVertical: inset } : { height: th, alignSelf: 'stretch', backgroundColor: color, marginHorizontal: inset };
  return <View testID={p.path} accessible={false} importantForAccessibility="no" accessibilityElementsHidden style={s} />;
}

export function Scroll(p: NodeProps): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const bs = boxStyle('Scroll', node.props, ctx.theme);
  const horizontal = node.props.axis !== 'vertical';
  const gesture = useNestedScroll(ctx, horizontal);
  const style = boxViewStyle(bs, parentDir, ctx);
  const { flexDirection: _fd, alignItems, justifyContent, columnGap, rowGap, paddingTop, paddingBottom, paddingLeft, paddingRight, ...outer } = style;
  return (
    <ScrollView
      testID={path}
      horizontal={horizontal}
      nestedScrollEnabled
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      snapToAlignment={node.props.snap === true ? 'start' : undefined}
      decelerationRate={node.props.snap === true ? 'fast' : 'normal'}
      bounces={false}
      overScrollMode="never"
      scrollEventThrottle={16}
      {...gesture}
      style={outer}
      contentContainerStyle={{ flexDirection: horizontal ? 'row' : 'column', alignItems, justifyContent, columnGap, rowGap, paddingTop, paddingBottom, paddingLeft, paddingRight } as ViewStyle}
    >
      {renderChildren(node, ctx, path, horizontal ? 'row' : 'column')}
    </ScrollView>
  );
}

export function Card(p: NodeProps): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const bs = boxStyle('Card', node.props, ctx.theme);
  const style = { ...boxViewStyle(bs, parentDir, ctx), overflow: 'hidden' } as ViewStyle;
  const media = node.children.some((c) => c.slot === 'media');
  const pad = { paddingTop: style.paddingTop, paddingRight: style.paddingRight, paddingBottom: style.paddingBottom, paddingLeft: style.paddingLeft };
  const body = media ? (
    <>
      <View>{renderChildren(node, ctx, path, 'column', 'media')}</View>
      <View style={{ ...pad, rowGap: style.rowGap, alignItems: style.alignItems, justifyContent: style.justifyContent }}>{renderChildren(node, ctx, path, 'column', null)}</View>
    </>
  ) : (
    renderChildren(node, ctx, path, 'column', null)
  );
  const outer: ViewStyle = media ? { ...style, paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0 } : style;
  if (node.handlers.tap) return <Tappable p={p} style={outer}>{body}</Tappable>;
  return (
    <View testID={path} style={outer} {...(typeof node.props.label === 'string' ? { accessibilityLabel: node.props.label } : {})}>
      {body}
    </View>
  );
}
