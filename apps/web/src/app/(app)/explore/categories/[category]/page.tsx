import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CategoryScreen } from '@/features/explore/BrowseScreens';

export const metadata: Metadata = { title: 'Category' };

const ID = /^[a-z][a-z0-9_]{1,31}$/;

export default async function Page({ params }: { params: Promise<{ category: string }> }) {
  const { category } = await params;
  if (!ID.test(category)) notFound();
  return <CategoryScreen category={category} />;
}
