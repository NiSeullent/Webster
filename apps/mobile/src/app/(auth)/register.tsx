import { useState } from 'react';
import { View } from 'react-native';
import { isApiError } from '@webster/sdk';
import { Button, Screen, Text, TextField, useTokens } from '@/ui';
import { useSession } from '@/lib/session';

const HANDLE_RE = /^[a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_]$/;

export default function RegisterScreen() {
  const { register } = useSession();
  const { c } = useTokens();
  const [f, setF] = useState({ display_name: '', handle: '', email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: k === 'handle' ? v.toLowerCase() : v }));

  async function submit() {
    const v: Record<string, string> = {};
    if (!f.display_name.trim()) v.display_name = 'Enter your name.';
    if (!HANDLE_RE.test(f.handle)) v.handle = '3–30 characters: a–z, 0–9, _ and .';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) v.email = 'Enter a valid email address.';
    if (f.password.length < 10) v.password = 'Use at least 10 characters.';
    setErrors(v);
    if (Object.keys(v).length) return;
    setPending(true);
    setError(null);
    try {
      await register({ display_name: f.display_name.trim(), handle: f.handle, email: f.email.trim(), password: f.password });
    } catch (e) {
      if (isApiError(e) && e.code === 'handle_taken') setErrors({ handle: 'That handle is taken.' });
      else if (isApiError(e) && e.code === 'email_taken') setErrors({ email: 'An account with this email already exists.' });
      else setError(isApiError(e) ? e.message : 'Can’t reach WEBSTER.');
      setPending(false);
    }
  }
  return (
    <Screen title="Create account" subtitle="Make sites, share stories, meet people.">
      {error ? (
        <Text accessibilityRole="alert" style={{ color: c.danger }}>
          {error}
        </Text>
      ) : null}
      <View style={{ gap: 16 }}>
        <TextField label="Name" value={f.display_name} onChangeText={set('display_name')} maxLength={50} error={errors.display_name} />
        <TextField label="Handle" value={f.handle} onChangeText={set('handle')} autoCapitalize="none" maxLength={30} error={errors.handle} />
        <TextField label="Email" value={f.email} onChangeText={set('email')} autoCapitalize="none" keyboardType="email-address" autoComplete="email" error={errors.email} />
        <TextField label="Password" value={f.password} onChangeText={set('password')} secureTextEntry autoComplete="new-password" error={errors.password} />
        <Button title="Create account" variant="primary" loading={pending} onPress={submit} />
      </View>
    </Screen>
  );
}
