import { Link } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, View } from 'react-native';
import { isApiError } from '@webster/sdk';
import { Button, Screen, Text, TextField, useTokens } from '@/ui';
import { useSession } from '@/lib/session';

export default function LoginScreen() {
  const { login } = useSession();
  const { c } = useTokens();
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function submit() {
    setPending(true);
    setError(null);
    try {
      await login(id, password); // Stack.Protected switches to the tabs once signed in
    } catch (e) {
      setError(isApiError(e) && e.status === 401 ? 'Wrong email, handle or password.' : isApiError(e) ? e.message : 'Can’t reach WEBSTER.');
      setPending(false);
    }
  }
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen edges={['top', 'bottom']} title="Sign in" subtitle="Welcome back to WEBSTER.">
        {error ? (
          <Text accessibilityRole="alert" style={{ color: c.danger }}>
            {error}
          </Text>
        ) : null}
        <View style={{ gap: 16 }}>
          <TextField label="Email or handle" autoCapitalize="none" autoComplete="username" textContentType="username" value={id} onChangeText={setId} />
          <TextField label="Password" secureTextEntry autoComplete="current-password" textContentType="password" value={password} onChangeText={setPassword} onSubmitEditing={submit} />
          <Button title="Sign in" variant="primary" loading={pending} disabled={!id || !password} onPress={submit} />
        </View>
        <Link href="/register" style={{ color: c.accent, textAlign: 'center', fontWeight: '600' }}>
          Create an account
        </Link>
      </Screen>
    </KeyboardAvoidingView>
  );
}
