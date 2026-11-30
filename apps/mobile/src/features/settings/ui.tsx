/** Small building blocks shared by the settings screens (src/app/settings/*). Service UI only. */
import type { ReactNode } from 'react';
import { Pressable, Switch, View } from 'react-native';
import { isApiError, isNetworkError } from '@webster/sdk';
import { Text, useTokens } from '@/ui';

export function errorText(e: unknown): string {
  if (isApiError(e)) return e.message || `Request failed (${e.status})`;
  if (isNetworkError(e)) return 'Can’t reach WEBSTER. Check your connection.';
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Text variant="footnote" secondary style={{ fontWeight: '600', textTransform: 'uppercase' }}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/** Single choice as a row of pills (accessibilityRole radio). */
export function Choice<K extends string>({ label, hint, value, options, onChange }: { label: string; hint?: string; value: K; options: ReadonlyArray<{ value: K; label: string }>; onChange: (v: K) => void }) {
  const { c, radius } = useTokens();
  return (
    <View style={{ gap: 6 }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text variant="bodyStrong">{label}</Text>
      {hint ? (
        <Text variant="footnote" secondary>
          {hint}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <Pressable
              key={o.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={`${label}: ${o.label}`}
              onPress={() => onChange(o.value)}
              style={{ minHeight: 40, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radius.full, borderWidth: 1, borderColor: on ? c.accent : c.border, backgroundColor: on ? c.accent : c.bgElevated }}
            >
              <Text variant="callout" style={{ color: on ? c.onAccent : c.text, fontWeight: '600' }}>
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function SwitchRow({ label, description, value, onChange, disabled }: { label: string; description?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const { c, space } = useTokens();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: c.bgElevated }}>
      <View style={{ flex: 1 }}>
        <Text variant="bodyStrong">{label}</Text>
        {description ? (
          <Text variant="footnote" secondary>
            {description}
          </Text>
        ) : null}
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} disabled={disabled} trackColor={{ true: c.accent, false: c.border }} />
    </View>
  );
}

export function InlineError({ message }: { message: string | null | undefined }) {
  const { c } = useTokens();
  if (!message) return null;
  return (
    <Text variant="footnote" style={{ color: c.danger }} accessibilityRole="alert">
      {message}
    </Text>
  );
}

export function longDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}
