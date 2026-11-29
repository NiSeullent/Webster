import type { Metadata } from 'next';
import { CollectionScreen } from '@/features/collections/CollectionScreens';

export const metadata: Metadata = { title: 'Collection' };

export default async function Page({ params }: { params: Promise<{ collectionId: string }> }) {
  const { collectionId } = await params;
  return <CollectionScreen collectionId={collectionId} />;
}
