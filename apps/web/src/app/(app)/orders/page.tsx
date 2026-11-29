import type { Metadata } from 'next';
import { OrdersScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Orders' };

export default function Page() {
  return <OrdersScreen />;
}
