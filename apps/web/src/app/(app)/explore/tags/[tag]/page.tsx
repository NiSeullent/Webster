import type { Metadata } from 'next';
import { TagScreen } from '@/features/explore/BrowseScreens';

export async function generateMetadata({ params }: { params: Promise<{ tag: string }> }): Promise<Metadata> {
  const { tag } = await params;
  return { title: `#${decodeURIComponent(tag)}` };
}

export default async function Page({ params }: { params: Promise<{ tag: string }> }) {
  const { tag } = await params;
  return <TagScreen tag={decodeURIComponent(tag)} />;
}
