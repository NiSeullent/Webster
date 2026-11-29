import type { Metadata } from 'next';
import { CollectionsScreen } from '@/features/collections/CollectionScreens';

export const metadata: Metadata = { title: 'Collections' };

export default function Page() {
  return <CollectionsScreen />;
}
