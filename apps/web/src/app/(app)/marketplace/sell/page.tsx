import type { Metadata } from 'next';
import { SellScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Sell' };

export default function Page() {
  return <SellScreen />;
}
