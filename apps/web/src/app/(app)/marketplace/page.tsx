import type { Metadata } from 'next';
import { MarketplaceScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Marketplace' };

export default function Page() {
  return <MarketplaceScreen />;
}
