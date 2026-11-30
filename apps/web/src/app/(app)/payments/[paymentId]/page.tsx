import type { Metadata } from 'next';
import { PaymentScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Payment' };

export default async function Page({ params }: { params: Promise<{ paymentId: string }> }) {
  const { paymentId } = await params;
  return <PaymentScreen paymentId={paymentId} />;
}
