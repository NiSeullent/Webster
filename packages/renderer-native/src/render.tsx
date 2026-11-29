/** Node dispatch for React Native, memoised by RenderNode identity, with error boundaries and placeholders. */
import { Component, memo, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import type { RenderNode } from '@webster/wir';
import { effectiveTextSize, iconDef, t } from '@webster/runtime';
import type { NativeRenderCtx } from './context.js';
import { NATIVE_COMPONENTS } from './registry.js';
import type { ParentDir } from './styles.js';

export interface NodeProps {
  readonly node: RenderNode;
  readonly ctx: NativeRenderCtx;
  readonly path: string;
  readonly parentDir: ParentDir;
  readonly top?: { index: number; count: number };
  /** Sole container child of a fill-viewport Section: grows to the section height (runtime sectionGrowChild). */
  readonly grow?: boolean;
}

export type NativeComponent = ComponentType<NodeProps>;

export function childPath(path: string, key: string): string {
  return path ? `${path}/${key}` : key;
}

function NodeViewImpl(props: NodeProps): ReactNode {
  const { node, ctx, path } = props;
  if (node.type === '#text') return typeof node.props.value === 'string' ? node.props.value : '';
  const C = NATIVE_COMPONENTS[node.type];
  if (!C) {
    ctx.report('WR4002', path, node.type);
    return <View testID={`wv-unknown:${path}`} style={{ minHeight: 24, backgroundColor: '#F2F2F5FF' }} importantForAccessibility="no" accessibilityElementsHidden />;
  }
  return <C {...props} />;
}

export const NodeView = memo(NodeViewImpl, (a, b) => a.node === b.node && a.ctx === b.ctx && a.path === b.path && a.parentDir === b.parentDir && a.top?.index === b.top?.index && a.top?.count === b.top?.count && a.grow === b.grow);

/** Children of a node; `slot` selects a named slot, `null` the default slot only. */
export function renderChildren(node: RenderNode, ctx: NativeRenderCtx, path: string, parentDir: ParentDir, slot?: string | null): ReactNode[] {
  const out: ReactNode[] = [];
  for (const c of node.children) {
    if (slot === null && c.slot !== undefined) continue;
    if (typeof slot === 'string' && c.slot !== slot) continue;
    if (c.type === '#text') {
      // Raw strings must sit inside <Text> on native.
      out.push(
        <Text key={c.key} allowFontScaling={false} style={{ color: ctx.theme.color('onSurface'), fontSize: effectiveTextSize(16, ctx.appearance.textScale) }}>
          {typeof c.props.value === 'string' ? c.props.value : ''}
        </Text>,
      );
      continue;
    }
    out.push(<NodeView key={c.key} node={c} ctx={ctx} path={childPath(path, c.key)} parentDir={parentDir} />);
  }
  return out;
}

/** Children of a text-bearing component, rendered inside its <Text> (runs stay raw strings). */
export function renderInline(node: RenderNode): string {
  let s = '';
  for (const c of node.children) if (c.type === '#text' && typeof c.props.value === 'string') s += c.props.value;
  return s;
}

export class NodeBoundary extends Component<{ ctx: NativeRenderCtx; path: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    this.props.ctx.report('WR4005', this.props.path, error?.message ?? 'render error');
  }
  override render(): ReactNode {
    if (this.state.failed) return <BoundaryPlaceholder ctx={this.props.ctx} />;
    return this.props.children;
  }
}

export function BoundaryPlaceholder({ ctx, minHeight }: { ctx: NativeRenderCtx; minHeight?: number | undefined }): ReactNode {
  const label = t('partUnavailable', ctx.uiLang);
  return (
    <View testID="wv-boundary" accessibilityLiveRegion="polite" accessibilityLabel={label} style={{ minHeight: minHeight ?? ctx.canvas.height, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F2F2F5FF', padding: 16 }}>
      <Text allowFontScaling={false} style={{ color: '#5C5E66FF', fontSize: effectiveTextSize(14, ctx.appearance.textScale) }}>
        {label}
      </Text>
    </View>
  );
}

/** Icon from the shared icon set via react-native-svg. */
export function Icon({ name, size = 20, color, label, ctx, path }: { name: string; size?: number; color?: string | undefined; label?: string | undefined; ctx?: NativeRenderCtx; path?: string }): ReactNode {
  const { def, known } = iconDef(name);
  if (!known && ctx && path !== undefined) ctx.report('WR4003', path, `unknown icon ${name}`);
  const c = color ?? ctx?.theme.color('onSurface') ?? '#000000FF';
  return (
    <View
      testID={`wv-icon:${known ? name : 'placeholder'}`}
      {...(label ? { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: label } : { accessible: false, importantForAccessibility: 'no' as const, accessibilityElementsHidden: true })}
      style={{ width: size, height: size }}
    >
      <Svg width={size} height={size} viewBox="0 0 24 24">
        {def.paths.map((d, i) => (
          <Path key={i} d={d} fill={def.filled ? c : 'none'} stroke={def.filled ? 'none' : c} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </Svg>
    </View>
  );
}
