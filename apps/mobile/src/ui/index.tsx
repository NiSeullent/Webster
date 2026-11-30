/**
 * WEBSTER service UI kit for React Native (tokens from @webster/ui-tokens, icons shared with the web app).
 * Service UI only: site content is rendered by @webster/renderer-native with site tokens.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text as RNText, TextInput, ToastAndroid, View, type ColorValue, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ICON_PATHS, ICON_STROKE_WIDTH, fontFamily, type ServiceIconName } from '@webster/ui-tokens';
import { isApiError, isNetworkError } from '@webster/sdk';
import { planActions, type ActionItem } from '@/lib/actions';
import { useTokens } from './theme';

export { useTokens };
export type { ActionItem };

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

export function Text({ variant = 'body', secondary, style, children, ...rest }: { variant?: Variant; secondary?: boolean; style?: TextStyle; children: ReactNode; numberOfLines?: number; accessibilityRole?: 'header' | 'text' | 'alert'; accessibilityLabel?: string }) {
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

/** Error text for an API / network failure (shared by QueryState, alerts and toasts). */
export function errorText(error: unknown): string {
  return isApiError(error) ? error.message : isNetworkError(error) ? 'Can’t reach WEBSTER. Check your connection.' : 'Something went wrong.';
}

/**
 * Loading / error / empty states, like the web <QueryState>. Every error (501 included) renders the error state with
 * the server's message; `privateTitle` replaces it for a 403 (e.g. a follower list hidden by privacy settings).
 * `feature` names what failed for screen readers.
 */
export function QueryState({ loading, error, empty, emptyTitle, emptyIcon, feature, onRetry, privateTitle, children }: { loading: boolean; error: unknown; empty?: boolean; emptyTitle?: string; emptyIcon?: ServiceIconName; feature?: string; onRetry?: () => void; privateTitle?: string; children?: ReactNode }) {
  const { c } = useTokens();
  if (loading && !error) return <ActivityIndicator accessibilityLabel="Loading" color={c.textSecondary} style={{ paddingVertical: 32 }} />;
  if (error) {
    if (privateTitle && isApiError(error) && error.status === 403) return <EmptyState icon="lock" title={privateTitle} description={error.message} />;
    return (
      <View accessibilityLabel={feature ? `${feature}: couldn’t load` : undefined}>
        <EmptyState icon="alert" title="Couldn’t load" description={errorText(error)} action={onRetry ? <Button title="Try again" onPress={onRetry} /> : undefined} />
      </View>
    );
  }
  if (empty) return <EmptyState icon={emptyIcon} title={emptyTitle ?? 'Nothing here yet'} />;
  return <>{children}</>;
}

/** Short confirmation (Android toast, iOS alert). */
export function notify(message: string): void {
  if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.SHORT);
  else Alert.alert(message);
}

/** Shows an API failure to the user. */
export function notifyError(e: unknown, title = 'Something went wrong'): void {
  Alert.alert(title, errorText(e));
}

/** Bottom sheet (React Native Modal) for service UI: members, settings, viewers, pickers. */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children?: ReactNode }) {
  const { c, radius, space } = useTokens();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)' }}>
        <Pressable accessibilityLabel="Close" style={{ flex: 1 }} onPress={onClose} />
        <SafeAreaView edges={['bottom']} style={{ backgroundColor: c.bg, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, maxHeight: '85%' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Text variant="title3" accessibilityRole="header">
                {title}
              </Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} onPress={onClose} style={{ padding: 6 }}>
              <Icon name="close" size={20} color={c.textSecondary} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
            {children}
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

interface ActionRequest {
  title: string;
  message?: string;
  actions: ActionItem[];
  cancel: ActionItem;
}
let presentActions: ((r: ActionRequest) => void) | null = null;

/**
 * A menu of actions (profile "More", conversation "Options", player "More"). A native alert when it fits; on Android a
 * menu of more than three buttons (Cancel included) opens the in-app sheet (`ActionSheetHost`), because the native
 * dialog drops every button after the third. Native alerts are cancelable (back / tap outside).
 */
export function showActions(title: string, actions: readonly ActionItem[], message?: string): void {
  const plan = planActions(Platform.OS, actions);
  if (plan.mode === 'sheet' && presentActions) {
    presentActions({ title, ...(message ? { message } : {}), actions: plan.actions, cancel: plan.cancel });
    return;
  }
  // No sheet host mounted (never the case under the root layout): fall back to a native alert of the first actions.
  const buttons = plan.mode === 'alert' ? plan.buttons : [...plan.actions.slice(0, 2), plan.cancel];
  Alert.alert(title, message, buttons, { cancelable: true, onDismiss: () => buttons.find((b) => b.style === 'cancel')?.onPress?.() });
}

/** Renders `showActions` sheets; mounted once in the root layout. */
export function ActionSheetHost() {
  const [req, setReq] = useState<ActionRequest | null>(null);
  useEffect(() => {
    const present = (r: ActionRequest) => setReq(r);
    presentActions = present;
    return () => {
      if (presentActions === present) presentActions = null;
    };
  }, []);
  const close = (run?: () => void) => {
    setReq(null);
    run?.();
  };
  return (
    <Sheet open={req !== null} onClose={() => close(req?.cancel.onPress)} title={req?.title ?? ''}>
      {req?.message ? <Text secondary>{req.message}</Text> : null}
      <View accessibilityRole="menu" style={{ gap: 8 }}>
        {req?.actions.map((a) => (
          <Button key={a.text} title={a.text} variant={a.style === 'destructive' ? 'danger' : 'secondary'} onPress={() => close(a.onPress)} />
        ))}
        <Button title={req?.cancel.text ?? 'Cancel'} variant="ghost" onPress={() => close(req?.cancel.onPress)} />
      </View>
    </Sheet>
  );
}

/** Single-choice chips (tabs, sort orders, settings choices). */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (v: T) => void }) {
  const { c } = useTokens();
  return (
    <View style={{ gap: 6 }}>
      <Text variant="footnote" secondary>
        {label}
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }} accessibilityRole="tablist" accessibilityLabel={label}>
        {options.map((o) => (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: o.value === value }}
            onPress={() => onChange(o.value)}
            style={{ minHeight: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center', backgroundColor: o.value === value ? c.text : c.surface }}
          >
            <Text variant="footnote" style={{ color: o.value === value ? c.bg : c.text }}>
              {o.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

/** Labeled switch row. */
export function SwitchRow({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
      <View style={{ flex: 1 }}>
        <Text>{label}</Text>
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} />
    </View>
  );
}

/** Small text button for inline tools (Reply, Edit, View replies…). */
export function TextButton({ title, onPress, danger, accessibilityLabel }: { title: string; onPress: () => void; danger?: boolean; accessibilityLabel?: string }) {
  const { c } = useTokens();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title} hitSlop={6} onPress={onPress} style={{ minHeight: 32, justifyContent: 'center', paddingHorizontal: 4 }}>
      <Text variant="footnote" style={{ color: danger ? c.danger : c.textSecondary, fontWeight: '600' }}>
        {title}
      </Text>
    </Pressable>
  );
}

/** "Load more" for cursor lists. */
export function LoadMore({ hasMore, loading, onPress }: { hasMore: boolean; loading: boolean; onPress: () => void }) {
  if (!hasMore) return null;
  return <Button title="Load more" variant="ghost" loading={loading} onPress={onPress} />;
}

export const fonts = fontFamily;
