import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getViewerOrNull } from '@/lib/api/server';
import { RegisterForm } from '@/features/auth/AuthForms';
import { safeNext } from '@/lib/safe-next';

export const metadata: Metadata = { title: 'Create account' };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  if (await getViewerOrNull()) redirect(safeNext(next));
  return <RegisterForm next={next} />;
}
