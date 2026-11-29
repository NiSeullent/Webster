import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getViewerOrNull } from '@/lib/api/server';
import { LoginForm } from '@/features/auth/AuthForms';
import { safeNext } from '@/lib/safe-next';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  if (await getViewerOrNull()) redirect(safeNext(next));
  return <LoginForm next={next} />;
}
