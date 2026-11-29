/** Media components: Image, Video, Audio, Gallery, Avatar, QRCode. Assets load only through host.assetUrl (R-10.6). */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import type { AssetValue, RenderValue } from '@webster/wir';
import { IMAGE_WIDTH_BUCKETS, blurhashAverage, colorHex, decodeBlurhash, dim, encodeQr, focalCrop, isAssetValue, isLengthValue, qrSvgPath, sizeStep, t } from '@webster/runtime';
import { tapHandlers, trapTab } from '../a11y.js';
import type { WebRenderCtx } from '../context.js';
import { useElementSize } from '../hooks.js';
import { Icon, NodeView, childPath, renderChildren, type NodeProps } from '../render.js';
import { sizeCss } from '../styles.js';

function ratioOf(props: Readonly<Record<string, RenderValue>>, asset: AssetValue | undefined): number | undefined {
  if (typeof props.ratio === 'number' && props.ratio > 0) return props.ratio;
  if (asset?.width && asset.height) return asset.width / asset.height;
  return undefined;
}

/**
 * `src` + `srcset` with width descriptors. Each candidate is requested at exactly its descriptor width (dpr 1): the
 * browser already multiplies the slot width by the device pixel ratio when it picks a `w` candidate, so passing the
 * page dpr here as well would fetch 2-3x the pixels the descriptor claims.
 */
export function srcSet(ctx: Pick<WebRenderCtx, 'assetUrl'>, asset: AssetValue, fit: 'cover' | 'contain', focal?: { x: number; y: number }): { src: string; srcSet: string } {
  const max = asset.width && asset.width > 0 ? asset.width : 2048;
  const widths: number[] = IMAGE_WIDTH_BUCKETS.filter((w) => w <= max);
  if (!widths.length) widths.push(Math.min(max, 160));
  const url = (w: number): string => ctx.assetUrl(asset, { width: w, dpr: 1, fit, format: 'auto', ...(focal ? { focal } : {}) });
  const src = url(widths.find((w) => w >= 828) ?? widths[widths.length - 1]!);
  return { src, srcSet: widths.map((w) => `${url(w)} ${w}w`).join(', ') };
}

const placeholderCache = new Map<string, string | null>();

/**
 * A BlurHash placeholder as a tiny 24-bit BMP data URL (16 px on the long side; the browser's smooth scaling of the
 * background blurs it). Works in SSR (no canvas). null for invalid hashes.
 */
export function blurhashDataUrl(hash: string, aspect = 1): string | null {
  const key = `${hash}|${aspect.toFixed(2)}`;
  const hit = placeholderCache.get(key);
  if (hit !== undefined) return hit;
  const w = aspect >= 1 ? 16 : Math.max(1, Math.round(16 * aspect));
  const h = aspect >= 1 ? Math.max(1, Math.round(16 / aspect)) : 16;
  const px = decodeBlurhash(hash, w, h);
  let out: string | null = null;
  if (px) {
    const row = Math.ceil((w * 3) / 4) * 4;
    const size = 54 + row * h;
    const b = new Uint8Array(size);
    const dv = new DataView(b.buffer);
    b[0] = 0x42;
    b[1] = 0x4d;
    dv.setUint32(2, size, true);
    dv.setUint32(10, 54, true);
    dv.setUint32(14, 40, true);
    dv.setInt32(18, w, true);
    dv.setInt32(22, -h, true); // top-down rows
    dv.setUint16(26, 1, true);
    dv.setUint16(28, 24, true);
    dv.setUint32(34, row * h, true);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = (y * w + x) * 4;
        const d = 54 + y * row + x * 3;
        b[d] = px[s + 2]!;
        b[d + 1] = px[s + 1]!;
        b[d + 2] = px[s]!;
      }
    }
    let bin = '';
    for (const c of b) bin += String.fromCharCode(c);
    out = `data:image/bmp;base64,${btoa(bin)}`;
  }
  if (placeholderCache.size > 500) placeholderCache.clear();
  placeholderCache.set(key, out);
  return out;
}

function focalOf(props: Readonly<Record<string, RenderValue>>, asset: AssetValue): { x: number; y: number } | undefined {
  const f = props.focal as { x?: number; y?: number } | undefined;
  if (f && typeof f.x === 'number' && typeof f.y === 'number') return { x: f.x, y: f.y };
  return asset.focal;
}

/** Responsive <img> with reserved space (D-13.2), placeholder colour (D-13.6) and focal cropping (D-13.4). */
export function Picture({ ctx, asset, alt, decorative, fit, ratio, radius, style, eager }: { ctx: WebRenderCtx; asset: AssetValue; alt: string; decorative: boolean; fit: 'cover' | 'contain'; ratio?: number | undefined; radius?: number; style?: CSSProperties; eager?: boolean }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  const [loaded, setLoaded] = useState(false);
  const focal = focalOf({}, asset);
  const { src, srcSet: set } = useMemo(() => srcSet(ctx, asset, fit, focal), [ctx, asset, fit, focal]);
  let objectPosition: string | undefined;
  if (fit === 'cover' && focal && size && asset.width && asset.height) {
    const c = focalCrop(size.width, size.height, asset.width, asset.height, focal);
    objectPosition = `${Math.round(c.x)}px ${Math.round(c.y)}px`;
  } else if (focal) objectPosition = `${focal.x * 100}% ${focal.y * 100}%`;
  // D-13.6: dominant colour (or the BlurHash average, or surfaceAlt), then the BlurHash, then the image fades in.
  const average = blurhashAverage(asset.placeholder);
  const tone = asset.dominant ?? average;
  const dominant = colorHex(tone ? ({ $t: 'color', hex: tone } as RenderValue) : undefined) ?? ctx.theme.color('surfaceAlt');
  const aspect = asset.width && asset.height ? asset.width / asset.height : (ratio ?? 1);
  const blur = !loaded && asset.placeholder ? blurhashDataUrl(asset.placeholder, aspect) : null;
  const rm = ctx.appearance.reducedMotion;
  const placeholderCss: CSSProperties = blur
    ? { backgroundImage: `url("${blur}")`, backgroundSize: fit === 'contain' ? 'contain' : 'cover', backgroundRepeat: 'no-repeat', backgroundPosition: 'center' }
    : {};
  return (
    <div ref={box} data-wv-placeholder={blur ? 'blurhash' : undefined} style={{ position: 'relative', overflow: 'hidden', backgroundColor: fit === 'contain' ? 'transparent' : dominant, ...placeholderCss, aspectRatio: ratio ? String(ratio) : undefined, borderRadius: radius, width: '100%', ...style }}>
      <img
        src={src}
        srcSet={set}
        sizes="min(100cqw, 520px)"
        alt={decorative ? '' : alt}
        {...(decorative ? { 'aria-hidden': true } : {})}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        draggable={false}
        onLoad={() => setLoaded(true)}
        style={{ width: '100%', height: '100%', objectFit: fit, objectPosition, opacity: loaded || rm ? 1 : 0, transition: rm ? undefined : `opacity ${ctx.theme.ms('motion.fast')}ms linear`, position: ratio ? 'absolute' : 'static', inset: 0 }}
      />
    </div>
  );
}

export function Image(p: NodeProps): ReactNode {
  const { node, ctx, path, parentDir } = p;
  const src = node.props.src;
  if (!isAssetValue(src)) return null;
  const fit = node.props.fit === 'contain' ? 'contain' : 'cover';
  const radius = isLengthValue(node.props.radius) ? node.props.radius.value : 0;
  const style: CSSProperties = { ...sizeCss(dim(node.props.width), dim(node.props.height), parentDir), opacity: typeof node.props.opacity === 'number' ? node.props.opacity : undefined };
  if (isLengthValue(node.props.border) && node.props.border.value > 0) style.border = `${node.props.border.value}px solid ${colorHex(node.props.borderColor) ?? ctx.theme.color('muted')}`;
  const picture = <Picture ctx={ctx} asset={src} alt={String(node.props.alt ?? '')} decorative={node.props.decorative === true} fit={fit} ratio={ratioOf(node.props, src)} radius={radius} style={style} eager={path.split('/').length <= 2} />;
  if (node.handlers.tap) {
    return (
      <div {...tapHandlers(node, ctx, path)} aria-label={node.a11y?.label} className="wv-tap" data-wv-key={path}>
        {picture}
      </div>
    );
  }
  return <div data-wv-key={path} style={{ display: 'contents' }}>{picture}</div>;
}

export function Avatar(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const size = sizeStep(node.props.size, ctx.theme, 'avatar');
  const src = node.props.src;
  const alt = String(node.props.alt ?? '');
  const ring = node.props.ring === true;
  const initials = alt
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => Array.from(w)[0]!.toUpperCase())
    .join('');
  const inner = isAssetValue(src) ? (
    <Picture ctx={ctx} asset={src} alt={alt} decorative={node.props.decorative === true} fit="cover" ratio={1} style={{ borderRadius: '50%', width: size, height: size }} eager />
  ) : (
    <span role={node.props.decorative === true ? undefined : 'img'} aria-label={node.props.decorative === true ? undefined : alt} aria-hidden={node.props.decorative === true ? true : undefined} style={{ width: size, height: size, borderRadius: '50%', background: ctx.theme.color('surfaceAlt'), color: ctx.theme.color('onSurfaceAlt'), display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: size * 0.38, fontWeight: 600 }}>
      {initials}
    </span>
  );
  const style: CSSProperties = { borderRadius: '50%', padding: ring ? 3 : 0, background: ring ? `conic-gradient(${ctx.theme.color('accent')}, ${ctx.theme.color('primary')}, ${ctx.theme.color('accent')})` : undefined, flex: 'none', alignSelf: 'center', width: 'fit-content' };
  if (node.handlers.tap) {
    return (
      <button type="button" className="wv-hit" style={style} aria-label={alt} onClick={() => ctx.dispatch(node, 'tap', {}, true, path)} data-wv-key={path}>
        {inner}
      </button>
    );
  }
  return (
    <span style={{ ...style, display: 'inline-flex' }} data-wv-key={path}>
      {inner}
    </span>
  );
}

function useMediaControl(ref: RefObject<HTMLMediaElement | null>, ctx: WebRenderCtx, active: boolean): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!active) el.pause?.();
  }, [ref, active]);
  useEffect(() => {
    const off = ctx.instance.onStatus((s) => {
      if (s !== 'ready') ref.current?.pause?.();
    });
    return off;
  }, [ctx, ref]);
}

export function Video(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const ref = useRef<HTMLVideoElement>(null);
  const src = node.props.src;
  const autoplay = node.props.autoplayAllowed === true && !ctx.inert;
  useMediaControl(ref, ctx, !ctx.inert);
  useEffect(() => {
    const el = ref.current;
    if (el && autoplay) {
      el.muted = true;
      void el.play?.()?.catch?.(() => {});
    }
  }, [autoplay]);
  if (!isAssetValue(src)) return null;
  const poster = isAssetValue(node.props.poster) ? ctx.assetUrl(node.props.poster, { width: 1080, fit: 'cover', format: 'auto' }) : undefined;
  const captions = isAssetValue(node.props.captions) ? ctx.assetUrl(node.props.captions) : undefined;
  const ratio = ratioOf(node.props, src) ?? 16 / 9;
  const radius = isLengthValue(node.props.radius) ? node.props.radius.value : 0;
  const ev = (name: string) => () => node.handlers[name] && ctx.dispatch(node, name, {}, false, path);
  return (
    <div style={{ position: 'relative', width: '100%', aspectRatio: String(ratio), borderRadius: radius, overflow: 'hidden', background: '#000000FF' }} data-wv-key={path}>
      <video
        ref={ref}
        src={ctx.assetUrl(src)}
        poster={poster}
        playsInline
        controls={node.props.controls !== false}
        muted={node.props.muted === true || autoplay}
        loop={node.props.loop === true}
        preload="metadata"
        aria-label={node.props.decorative === true ? undefined : String(node.props.alt ?? '')}
        aria-hidden={node.props.decorative === true ? true : undefined}
        style={{ width: '100%', height: '100%', objectFit: node.props.fit === 'contain' ? 'contain' : 'cover' }}
        onPlay={ev('play')}
        onPause={ev('pause')}
        onEnded={ev('end')}
      >
        {captions ? <track kind="captions" src={captions} default /> : null}
      </video>
    </div>
  );
}

export function Audio(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  useMediaControl(ref, ctx, !ctx.inert);
  const src = node.props.src;
  if (!isAssetValue(src)) return null;
  const title = String(node.props.title ?? '');
  const artist = typeof node.props.artist === 'string' ? node.props.artist : undefined;
  const ev = (name: string) => () => node.handlers[name] && ctx.dispatch(node, name, {}, false, path);
  return (
    <div role="group" aria-label={title} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 12, borderRadius: 14, background: ctx.theme.color('surfaceAlt'), color: ctx.theme.color('onSurfaceAlt') }} data-wv-key={path}>
      <button
        type="button"
        className="wv-hit"
        aria-label={`${t(playing ? 'pause' : 'play', ctx.uiLang)} ${title}`}
        style={{ width: 44, height: 44, borderRadius: 22, background: ctx.theme.color('primary'), color: ctx.theme.color('onPrimary'), display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        onClick={() => {
          const el = ref.current;
          if (!el) return;
          if (el.paused) void el.play?.()?.catch?.(() => {});
          else el.pause();
        }}
      >
        <Icon name={playing ? 'pause' : 'play'} size={20} />
      </button>
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <span style={{ fontWeight: 600 }}>{title}</span>
        {artist ? <span style={{ color: ctx.theme.color('muted') }}>{artist}</span> : null}
      </div>
      <audio
        ref={ref}
        src={ctx.assetUrl(src)}
        loop={node.props.loop === true}
        preload="none"
        onPlay={() => {
          setPlaying(true);
          ev('play')();
        }}
        onPause={() => {
          setPlaying(false);
          ev('pause')();
        }}
        onEnded={ev('end')}
      />
    </div>
  );
}

export function Gallery(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const carousel = node.props.layout !== 'grid';
  const gap = isLengthValue(node.props.gap) ? node.props.gap.value : 0;
  const radius = isLengthValue(node.props.radius) ? node.props.radius.value : 0;
  const cols = typeof node.props.columns === 'number' ? Math.max(1, Math.round(node.props.columns)) : 3;
  const [viewer, setViewer] = useState<number | null>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  // The full-screen viewer is modal: focus returns to the control that opened it (A10 Q1).
  const opener = useRef<HTMLElement | null>(null);
  const openViewer = (i: number): void => {
    opener.current = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
    setViewer(i);
  };
  const closeViewer = (): void => {
    setViewer(null);
    opener.current?.focus?.();
  };
  const scroller = useRef<HTMLDivElement>(null);
  const index = useRef(0);
  const items = node.children.filter((c) => c.type === 'Image' || c.type === 'Video');
  const n = items.length;
  const onScroll = (): void => {
    const el = scroller.current;
    if (!el || el.clientWidth === 0) return;
    const i = Math.round(el.scrollLeft / (el.clientWidth + gap));
    if (i !== index.current) {
      index.current = i;
      if (node.handlers.change) ctx.dispatch(node, 'change', { index: i }, true, path);
    }
  };
  const cell = (c: (typeof items)[number], i: number): ReactNode => (
    <div
      key={c.key}
      role="group"
      aria-roledescription="slide"
      aria-label={t('itemOf', ctx.uiLang, { i: i + 1, n })}
      style={{ flex: carousel ? '0 0 100%' : undefined, borderRadius: radius, overflow: 'hidden', position: 'relative' }}
    >
      <NodeViewProxy p={{ ...p, node: c, path: childPath(path, c.key), parentDir: 'column' }} />
      {node.props.viewer !== false ? (
        <button type="button" className="wv-sr" onClick={() => openViewer(i)}>
          {t('openViewer', ctx.uiLang)}
        </button>
      ) : null}
    </div>
  );
  return (
    <div role="group" data-wv-key={path} style={{ position: 'relative' }}>
      {carousel ? (
        <div ref={scroller} className="wv-scroll-x wv-snap" data-wv-gesture="x" onScroll={onScroll} style={{ display: 'flex', gap, scrollSnapType: 'x mandatory' }} onClick={(e) => (node.props.viewer !== false && e.target instanceof Element && e.target.tagName === 'IMG' ? openViewer(index.current) : undefined)}>
          {items.map(cell)}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap }}>{items.map(cell)}</div>
      )}
      {viewer !== null && items[viewer] ? (
        <div role="dialog" aria-modal="true" aria-label={t('itemOf', ctx.uiLang, { i: viewer + 1, n })} className="wv-dialog-layer" style={{ position: 'fixed', background: '#000000E6', justifyContent: 'center' }} ref={viewerRef} onKeyDown={(e) => (e.key === 'Escape' ? closeViewer() : trapTab(e, viewerRef.current))}>
          <button type="button" autoFocus aria-label={t('close', ctx.uiLang)} onClick={closeViewer} style={{ position: 'absolute', top: 12, right: 12, width: 44, height: 44, color: '#FFFFFFFF' }}>
            <Icon name="x" size={24} />
          </button>
          <div style={{ padding: 16 }}>{renderChildren({ ...node, children: [items[viewer]!] }, ctx, path, 'column')}</div>
        </div>
      ) : null}
    </div>
  );
}

function NodeViewProxy({ p }: { p: NodeProps }): ReactNode {
  return <NodeView node={p.node} ctx={p.ctx} path={p.path} parentDir={p.parentDir} />;
}

export function QRCode(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const value = String(node.props.value ?? '').slice(0, 1024);
  const qr = useMemo(() => encodeQr(value), [value]);
  const size = isLengthValue(node.props.size) ? node.props.size.value : 160;
  const fg = colorHex(node.props.color) ?? '#000000FF';
  const bg = colorHex(node.props.background) ?? '#FFFFFFFF';
  if (!qr) {
    ctx.report('WR4003', path, 'QR payload too long');
    return null;
  }
  const m = qr.size + 8;
  return (
    <svg role="img" aria-label={String(node.props.label ?? '')} width={size} height={size} viewBox={`0 0 ${m} ${m}`} shapeRendering="crispEdges" style={{ flex: 'none' }} data-wv-key={path} data-wv-qr-version={qr.version}>
      <rect width={m} height={m} fill={bg} />
      <path d={qrSvgPath(qr)} fill={fg} />
    </svg>
  );
}

