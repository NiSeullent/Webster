import type { Metadata } from 'next';
import { OrderScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Order' };

export default async function Page({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return <OrderScreen orderId={orderId} />;
}
