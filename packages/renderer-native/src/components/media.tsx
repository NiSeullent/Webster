/** Media components on React Native. Assets load only through host.assetUrl (R-10.6). */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Image as RNImage, Pressable, ScrollView, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import type { AssetValue, RenderValue } from '@webster/wir';
import { blurhashAverage, colorHex, dim, encodeQr, focalCrop, imageRequestWidth, isAssetValue, isLengthValue, qrSvgPath, sizeStep, t } from '@webster/runtime';
import type { NativeRenderCtx } from '../context.js';
import { Icon, NodeView, childPath, type NodeProps } from '../render.js';
import { sizeStyle, type MViewStyle } from '../styles.js';
import { useNestedScroll } from '../gesture.js';

function ratioOf(props: Readonly<Record<string, RenderValue>>, asset: AssetValue | undefined): number | undefined {
  if (typeof props.ratio === 'number' && props.ratio > 0) return props.ratio;
  if (asset?.width && asset.height) return asset.width / asset.height;
  return undefined;
}

/** Image with reserved space, dominant-colour placeholder and focal-point cropping in a clipping view (D-13.4). */
export function Picture({ ctx, asset, alt, decorative, fit, ratio, radius, style }: { ctx: NativeRenderCtx; asset: AssetValue; alt: string; decorative: boolean; fit: 'cover' | 'contain'; ratio?: number | undefined; radius?: number; style?: ViewStyle }): ReactNode {
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const width = box?.width ?? ctx.canvas.width;
  const req = imageRequestWidth(width, ctx.dpr, { dataSaver: ctx.instance.dataSaver, ...(asset.width ? { intrinsicWidth: asset.width } : {}) });
  const focal = asset.focal;
  const uri = ctx.assetUrl(asset, { width: req.width, dpr: req.dpr, fit, format: 'auto', ...(focal ? { focal } : {}) });
  // D-13.6: dominant colour, else the BlurHash average colour (asset.placeholder), else surfaceAlt.
  const placeholder = asset.dominant && /^#[0-9A-F]{8}$/.test(asset.dominant) ? asset.dominant : (blurhashAverage(asset.placeholder) ?? ctx.theme.color('surfaceAlt'));
  const crop = fit === 'cover' && box && asset.width && asset.height ? focalCrop(box.width, box.height, asset.width, asset.height, focal) : null;
  return (
    <View
      onLayout={(e: LayoutChangeEvent) => setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
      style={{ overflow: 'hidden', width: '100%', ...(ratio ? { aspectRatio: ratio } : {}), backgroundColor: fit === 'contain' ? 'transparent' : placeholder, borderRadius: radius, ...style }}
      {...(decorative ? { accessible: false, importantForAccessibility: 'no' as const, accessibilityElementsHidden: true } : { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: alt })}
    >
      <RNImage
        source={{ uri }}
        resizeMode={crop ? 'stretch' : fit}
        fadeDuration={ctx.appearance.reducedMotion ? 0 : ctx.theme.ms('motion.fast')}
        style={crop ? { position: 'absolute', left: crop.x, top: crop.y, width: crop.width, height: crop.height } : { width: '100%', height: '100%' }}
      />
    </View>
  );
}

export function Image(p: NodeProps): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const src = node.props.src;
  if (!isAssetValue(src)) return null;
  const style: MViewStyle = { ...sizeStyle(dim(node.props.width), dim(node.props.height), parentDir, ctx) };
  if (typeof node.props.opacity === 'number') style.opacity = node.props.opacity;
  if (isLengthValue(node.props.border) && node.props.border.value > 0) {
    style.borderWidth = node.props.border.value;
    style.borderColor = colorHex(node.props.borderColor) ?? ctx.theme.color('muted');
  }
  const pic = <Picture ctx={ctx} asset={src} alt={String(node.props.alt ?? '')} decorative={node.props.decorative === true} fit={node.props.fit === 'contain' ? 'contain' : 'cover'} ratio={ratioOf(node.props, src)} radius={isLengthValue(node.props.radius) ? node.props.radius.value : 0} style={style} />;
  if (node.handlers.tap)
    return (
      <Pressable testID={path} accessibilityRole="imagebutton" accessibilityLabel={node.a11y?.label} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)}>
        {pic}
      </Pressable>
    );
  return <View testID={path}>{pic}</View>;
}

export function Avatar(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const size = sizeStep(node.props.size, ctx.theme, 'avatar');
  const alt = String(node.props.alt ?? '');
  const decorative = node.props.decorative === true;
  const src = node.props.src;
  const ring = node.props.ring === true;
  const initials = alt
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => Array.from(w)[0]!.toUpperCase())
    .join('');
  const inner = isAssetValue(src) ? (
    <Picture ctx={ctx} asset={src} alt={alt} decorative={decorative} fit="cover" ratio={1} style={{ width: size, height: size, borderRadius: size / 2 }} />
  ) : (
    <View accessible={!decorative} accessibilityRole="image" accessibilityLabel={decorative ? undefined : alt} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: ctx.theme.color('surfaceAlt'), alignItems: 'center', justifyContent: 'center' }}>
      <Text allowFontScaling={false} style={{ fontSize: size * 0.38, fontWeight: '600', color: ctx.theme.color('onSurfaceAlt') }}>
        {initials}
      </Text>
    </View>
  );
  const wrap: ViewStyle = { borderRadius: (size + 6) / 2, padding: ring ? 3 : 0, backgroundColor: ring ? ctx.theme.color('accent') : undefined, alignSelf: 'center' };
  if (node.handlers.tap)
    return (
      <Pressable testID={path} accessibilityRole="button" accessibilityLabel={alt} hitSlop={8} style={wrap} onPress={() => ctx.dispatch(node, 'tap', {}, true, path)}>
        {inner}
      </Pressable>
    );
  return (
    <View testID={path} style={wrap}>
      {inner}
    </View>
  );
}

function MediaFallback({ p, kind }: { p: NodeProps; kind: 'video' | 'audio' }): ReactNode {
  const { node, ctx } = p;
  const poster = isAssetValue(node.props.poster) ? node.props.poster : undefined;
  const label = kind === 'audio' ? String(node.props.title ?? '') : String(node.props.alt ?? '');
  return (
    <View accessible accessibilityRole={kind === 'video' ? 'image' : 'text'} accessibilityLabel={label} style={{ borderRadius: 14, overflow: 'hidden', backgroundColor: '#000000FF', ...(kind === 'video' ? { aspectRatio: ratioOf(node.props, isAssetValue(node.props.src) ? node.props.src : undefined) ?? 16 / 9 } : { padding: 12 }) }}>
      {poster ? <Picture ctx={ctx} asset={poster} alt="" decorative fit="cover" /> : null}
      {kind === 'audio' ? (
        <Text allowFontScaling={false} style={{ color: '#FFFFFFFF' }}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

function useMediaPaused(ctx: NativeRenderCtx): boolean {
  const [status, setStatus] = useState(ctx.instance.status);
  useEffect(() => ctx.instance.onStatus(setStatus), [ctx]);
  return ctx.inert || status !== 'ready';
}

export function Video(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const paused = useMediaPaused(ctx);
  const src = node.props.src;
  if (!isAssetValue(src)) return null;
  const Player = ctx.media?.Video;
  if (!Player) return <View testID={path}><MediaFallback p={p} kind="video" /></View>;
  const ev = (name: string) => () => node.handlers[name] && ctx.dispatch(node, name, {}, false, path);
  return (
    <View testID={path} style={{ aspectRatio: ratioOf(node.props, src) ?? 16 / 9, borderRadius: isLengthValue(node.props.radius) ? node.props.radius.value : 0, overflow: 'hidden' }}>
      <Player
        kind="video"
        uri={ctx.assetUrl(src)}
        posterUri={isAssetValue(node.props.poster) ? ctx.assetUrl(node.props.poster, { width: 1080, fit: 'cover' }) : undefined}
        autoplay={node.props.autoplayAllowed === true && !paused}
        muted={node.props.muted === true || node.props.autoplayAllowed === true}
        loop={node.props.loop === true}
        controls={node.props.controls !== false}
        paused={paused}
        accessibilityLabel={node.props.decorative === true ? undefined : String(node.props.alt ?? '')}
        onPlay={ev('play')}
        onPause={ev('pause')}
        onEnd={ev('end')}
      />
    </View>
  );
}

export function Audio(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const paused = useMediaPaused(ctx);
  const src = node.props.src;
  if (!isAssetValue(src)) return null;
  const Player = ctx.media?.Audio;
  const title = String(node.props.title ?? '');
  const ev = (name: string) => () => node.handlers[name] && ctx.dispatch(node, name, {}, false, path);
  return (
    <View testID={path} accessibilityLabel={title} style={{ flexDirection: 'row', alignItems: 'center', columnGap: 12, padding: 12, borderRadius: 14, backgroundColor: ctx.theme.color('surfaceAlt') }}>
      {Player ? (
        <Player kind="audio" uri={ctx.assetUrl(src)} autoplay={false} muted={false} loop={node.props.loop === true} controls paused={paused} accessibilityLabel={`${t('play', ctx.uiLang)} ${title}`} onPlay={ev('play')} onPause={ev('pause')} onEnd={ev('end')} />
      ) : (
        <Icon name="music" size={24} color={ctx.theme.color('onSurfaceAlt')} />
      )}
      <View>
        <Text allowFontScaling={false} style={{ fontWeight: '600', color: ctx.theme.color('onSurfaceAlt') }}>
          {title}
        </Text>
        {typeof node.props.artist === 'string' ? (
          <Text allowFontScaling={false} style={{ color: ctx.theme.color('muted') }}>
            {node.props.artist}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function Gallery(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const carousel = node.props.layout !== 'grid';
  const gap = isLengthValue(node.props.gap) ? node.props.gap.value : 0;
  const cols = typeof node.props.columns === 'number' ? Math.max(1, Math.round(node.props.columns)) : 3;
  const [width, setWidth] = useState(ctx.canvas.width);
  const [index, setIndex] = useState(0);
  const strip = useNestedScroll(ctx, true);
  const items = node.children.filter((c) => c.type === 'Image' || c.type === 'Video');
  const n = items.length;
  const viewer = node.props.viewer !== false;
  const open = (i: number): void => {
    if (!viewer || !items[i]) return;
    const close = (): void => ctx.setOverlay(path, null);
    ctx.setOverlay(
      path,
      <View testID={`${path}:viewer`} accessibilityViewIsModal accessibilityLabel={t('itemOf', ctx.uiLang, { i: i + 1, n })} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000000E6', justifyContent: 'center', padding: 16 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('close', ctx.uiLang)} onPress={close} style={{ position: 'absolute', top: 12, right: 12, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="x" size={24} color="#FFFFFFFF" />
        </Pressable>
        <NodeView node={items[i]!} ctx={ctx} path={childPath(path, items[i]!.key)} parentDir="column" />
      </View>,
    );
  };
  const cell = (c: (typeof items)[number], i: number, w: number): ReactNode => (
    <Pressable key={c.key} accessibilityLabel={t('itemOf', ctx.uiLang, { i: i + 1, n })} accessibilityHint={viewer ? t('openViewer', ctx.uiLang) : undefined} onPress={() => open(i)} style={{ width: w }}>
      <NodeView node={c} ctx={ctx} path={childPath(path, c.key)} parentDir="column" />
    </Pressable>
  );
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const i = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width + gap));
    if (i !== index) {
      setIndex(i);
      if (node.handlers.change) ctx.dispatch(node, 'change', { index: i }, true, path);
    }
  };
  return (
    <View testID={path} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
      {carousel ? (
        <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} {...strip} onMomentumScrollEnd={onScroll} contentContainerStyle={{ columnGap: gap }} nestedScrollEnabled>
          {items.map((c, i) => cell(c, i, width))}
        </ScrollView>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: gap, rowGap: gap }}>{items.map((c, i) => cell(c, i, (width - gap * (cols - 1)) / cols))}</View>
      )}
    </View>
  );
}

export function QRCode(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const value = String(node.props.value ?? '').slice(0, 1024);
  const qr = useMemo(() => encodeQr(value), [value]);
  const size = isLengthValue(node.props.size) ? node.props.size.value : 160;
  if (!qr) {
    ctx.report('WR4003', path, 'QR payload too long');
    return null;
  }
  const m = qr.size + 8;
  return (
    <View testID={path} accessible accessibilityRole="image" accessibilityLabel={String(node.props.label ?? '')} style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={`0 0 ${m} ${m}`}>
        <Rect width={m} height={m} fill={colorHex(node.props.background) ?? '#FFFFFFFF'} />
        <Path d={qrSvgPath(qr)} fill={colorHex(node.props.color) ?? '#000000FF'} />
      </Svg>
    </View>
  );
}
