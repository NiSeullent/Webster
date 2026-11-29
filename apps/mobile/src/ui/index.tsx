/**
 * WEBSTER service UI kit for React Native (tokens from @webster/ui-tokens, icons shared with the web app).
 * Service UI only: site content is rendered by @webster/renderer-native with site tokens.
 */
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text as RNText, TextInput, View, type ColorValue, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ICON_PATHS, ICON_STROKE_WIDTH, fontFamily, type ServiceIconName } from '@webster/ui-tokens';
import { isApiError, isNetworkError } from '@webster/sdk';
import { useTokens } from './theme';

export { useTokens };

export function Icon({ name, size = 24, color, filled }: { name: ServiceIconName; size?: number; color?: ColorValue; filled?: boolean }) {
  const { c } = useTokens();
  const stroke = color ?? c.text;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? stroke : 'none'} stroke={stroke} strokeWidth={ICON_STROKE_WIDTH} strokeLinecap="round" strokeLinejoin="round" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Path d={ICON_PATHS[name]} />
    </Svg>
  );
}

type Variant = 'title1' | 'title2' | 'title3' | 'body' | 'bodyStrong' | 'callout' | 'footnote' | 'caption';

export function Text({ variant = 'body', secondary, style, children, ...rest }: { variant?: Variant; secondary?: boolean; style?: TextStyle; children: ReactNode; numberOfLines?: number; accessibilityRole?: 'header' | 'text' | 'alert' }) {
  const { c, type } = useTokens();
  const t = type[variant];
  return (
    <RNText style={[{ color: secondary ? c.textSecondary : c.text, fontSize: t.size, lineHeight: t.line, fontWeight: String(t.weight) as TextStyle['fontWeight'] }, style]} {...rest}>
      {children}
    </RNText>
  );
}

/** Scrollable screen with safe-area padding; `title` renders the screen's header text. */
export function Screen({ title, subtitle, children, scroll = true, edges }: { title?: string; subtitle?: string; children?: ReactNode; scroll?: boolean; edges?: Array<'top' | 'bottom'> }) {
  const { c, space } = useTokens();
  const body = (
    <View style={{ gap: space.xxl, padding: space.lg }}>
      {title ? (
        <View style={{ gap: 2 }}>
          <Text variant="title1" accessibilityRole="header">
            {title}
          </Text>
          {subtitle ? <Text secondary>{subtitle}</Text> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
  return (
    <SafeAreaView edges={edges ?? []} style={{ flex: 1, backgroundColor: c.bg }}>
      {scroll ? <ScrollView contentInsetAdjustmentBehavior="automatic">{body}</ScrollView> : body}
    </SafeAreaView>
  );
}

export function Button({ title, onPress, variant = 'secondary', loading, disabled, icon, style }: { title: string; onPress?: () => void; variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; loading?: boolean; disabled?: boolean; icon?: ServiceIconName; style?: ViewStyle }) {
  const { c, radius } = useTokens();
  const bg = variant === 'primary' ? c.accent : variant === 'danger' ? c.danger : variant === 'secondary' ? c.surface : 'transparent';
  const fg = variant === 'primary' ? c.onAccent : variant === 'danger' ? c.onDanger : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(disabled || loading), busy: Boolean(loading) }}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [
        { minHeight: 48, borderRadius: radius.full, backgroundColor: bg, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 },
        variant === 'secondary' && { borderWidth: StyleSheet.hairlineWidth, borderColor: c.border },
        style,
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : icon ? <Icon name={icon} size={18} color={fg} /> : null}
      <RNText style={{ color: fg, fontWeight: '600', fontSize: 16 }}>{title}</RNText>
    </Pressable>
  );
}

export function TextField({ label, error, ...rest }: { label: string; error?: string | null } & TextInputProps) {
  const { c, radius } = useTokens();
  return (
    <View style={{ gap: 4 }}>
      <Text variant="footnote" style={{ fontWeight: '600' }}>
        {label}
      </Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={c.textTertiary}
        style={{ minHeight: 48, borderRadius: radius.md, borderWidth: 1, borderColor: error ? c.danger : c.borderStrong, paddingHorizontal: 12, color: c.text, backgroundColor: c.bg, fontSize: 16, fontFamily: undefined }}
        {...rest}
      />
      {error ? (
        <Text variant="footnote" style={{ color: c.danger }} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export function ListRow({ title, subtitle, icon, trailing, onPress }: { title: string; subtitle?: string; icon?: ServiceIconName; trailing?: ReactNode; onPress?: () => void }) {
  const { c, space } = useTokens();
  return (
    <Pressable accessibilityRole={onPress ? 'button' : undefined} onPress={onPress} disabled={!onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: pressed ? c.surface : c.bgElevated })}>
      {icon ? (
        <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={icon} size={20} color={c.textSecondary} />
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="footnote" secondary numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
      {onPress ? <Icon name="forward" size={18} color={c.textTertiary} /> : null}
    </Pressable>
  );
}

export function List({ children }: { children: ReactNode }) {
  const { c, radius } = useTokens();
  return <View style={{ borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, overflow: 'hidden', backgroundColor: c.bgElevated }}>{children}</View>;
}

export function EmptyState({ icon = 'info', title, description, action }: { icon?: ServiceIconName; title: string; description?: string; action?: ReactNode }) {
  const { c } = useTokens();
  return (
    <View style={{ alignItems: 'center', gap: 8, paddingVertical: 48, paddingHorizontal: 16 }}>
      <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={28} color={c.textSecondary} />
      </View>
      <Text variant="title3" style={{ textAlign: 'center' }}>
        {title}
      </Text>
      {description ? (
        <Text secondary style={{ textAlign: 'center' }}>
          {description}
        </Text>
      ) : null}
      {action}
    </View>
  );
}

/** Loading / 501 coming soon / error / empty states, like the web <QueryState>. */
export function QueryState({ loading, error, empty, emptyTitle, emptyIcon, feature, onRetry, children }: { loading: boolean; error: unknown; empty?: boolean; emptyTitle?: string; emptyIcon?: ServiceIconName; feature?: string; onRetry?: () => void; children?: ReactNode }) {
  const { c } = useTokens();
  if (loading && !error) return <ActivityIndicator accessibilityLabel="Loading" color={c.textSecondary} style={{ paddingVertical: 32 }} />;
  if (error) {
    if (isApiError(error) && error.status === 501) return <EmptyState icon="info" title="Coming soon" description={`${feature ?? 'This feature'} isn’t available on this server yet.`} />;
    const message = isApiError(error) ? error.message : isNetworkError(error) ? 'Can’t reach WEBSTER. Check your connection.' : 'Something went wrong.';
    return <EmptyState icon="alert" title="Couldn’t load" description={message} action={onRetry ? <Button title="Try again" onPress={onRetry} /> : undefined} />;
  }
  if (empty) return <EmptyState icon={emptyIcon} title={emptyTitle ?? 'Nothing here yet'} />;
  return <>{children}</>;
}

export const fonts = fontFamily;
