'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { isApiError } from '@webster/sdk';
import { Button, Input } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { errorMessage } from '@/lib/api/QueryState';
import { safeNext } from '@/lib/safe-next';
import s from './auth.module.css';


function fieldIssues(e: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isApiError(e)) for (const i of e.details.issues ?? []) out[i.path.replace(/^\//, '')] = i.message;
  return out;
}

export function LoginForm({ next }: { next?: string }) {
  const router = useRouter();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      await browserApi().call('login', { body: { login: login.trim(), password, client_kind: 'web' } });
      router.replace(safeNext(next));
      router.refresh();
    } catch (err) {
      setError(isApiError(err) && err.status === 401 ? 'Wrong email, handle or password.' : errorMessage(err));
      setPending(false);
    }
  }

  return (
    <>
      <div>
        <h1 className={s.title}>Sign in</h1>
        <p className={s.lead}>Welcome back to WEBSTER.</p>
      </div>
      <form className={s.form} onSubmit={onSubmit} noValidate aria-label="Sign in">
        {error && (
          <p className={s.formError} role="alert">
            {error}
          </p>
        )}
        <Input label="Email or handle" name="login" autoComplete="username" required minLength={3} value={login} onChange={(e) => setLogin(e.target.value)} />
        <Input label="Password" name="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button type="submit" variant="primary" size="lg" block loading={pending} disabled={!login || !password}>
          Sign in
        </Button>
      </form>
      <p className={s.alt}>
        New to WEBSTER? <Link href={next ? `/register?next=${encodeURIComponent(next)}` : '/register'}>Create an account</Link>
      </p>
    </>
  );
}

const HANDLE_RE = /^[a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_]$/;

export function RegisterForm({ next }: { next?: string }) {
  const router = useRouter();
  const [form, setForm] = useState({ display_name: '', handle: '', email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  function validate(): Record<string, string> {
    const v: Record<string, string> = {};
    if (!form.display_name.trim()) v.display_name = 'Enter your name.';
    if (!HANDLE_RE.test(form.handle)) v.handle = '3–30 characters: lowercase letters, numbers, _ and .';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) v.email = 'Enter a valid email address.';
    if (form.password.length < 10) v.password = 'Use at least 10 characters.';
    return v;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const v = validate();
    setErrors(v);
    if (Object.keys(v).length) return;
    setPending(true);
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await browserApi().call('register', {
        body: {
          email: form.email.trim(),
          password: form.password,
          handle: form.handle,
          display_name: form.display_name.trim(),
          client_kind: 'web',
          ...(timezone && timezone.length <= 64 ? { timezone } : {}),
        },
      });
      router.replace(safeNext(next));
      router.refresh();
    } catch (err) {
      if (isApiError(err) && err.code === 'handle_taken') setErrors({ handle: 'That handle is taken.' });
      else if (isApiError(err) && err.code === 'email_taken') setErrors({ email: 'An account with this email already exists.' });
      else {
        const issues = fieldIssues(err);
        if (Object.keys(issues).length) setErrors(issues);
        setError(errorMessage(err));
      }
      setPending(false);
    }
  }

  return (
    <>
      <div>
        <h1 className={s.title}>Create account</h1>
        <p className={s.lead}>Make sites, share stories, meet people.</p>
      </div>
      <form className={s.form} onSubmit={onSubmit} noValidate aria-label="Create account">
        {error && (
          <p className={s.formError} role="alert">
            {error}
          </p>
        )}
        <Input label="Name" name="display_name" autoComplete="name" maxLength={50} value={form.display_name} onChange={set('display_name')} error={errors.display_name} />
        <Input
          label="Handle"
          name="handle"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={30}
          value={form.handle}
          onChange={(e) => setForm((f) => ({ ...f, handle: e.target.value.toLowerCase() }))}
          hint="Your profile lives at /@handle."
          error={errors.handle}
        />
        <Input label="Email" name="email" type="email" autoComplete="email" value={form.email} onChange={set('email')} error={errors.email} />
        <Input label="Password" name="password" type="password" autoComplete="new-password" value={form.password} onChange={set('password')} hint="At least 10 characters." error={errors.password} />
        <Button type="submit" variant="primary" size="lg" block loading={pending}>
          Create account
        </Button>
      </form>
      <p className={s.alt}>
        Already have an account? <Link href={next ? `/login?next=${encodeURIComponent(next)}` : '/login'}>Sign in</Link>
      </p>
    </>
  );
}
