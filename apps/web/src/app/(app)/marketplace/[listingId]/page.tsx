import type { Metadata } from 'next';
import { ListingScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Marketplace' };

export default async function Page({ params }: { params: Promise<{ listingId: string }> }) {
  const { listingId } = await params;
  return <ListingScreen listingId={listingId} />;
}
