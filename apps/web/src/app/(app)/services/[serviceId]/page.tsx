import type { Metadata } from 'next';
import { ServiceScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Service' };

export default async function Page({ params }: { params: Promise<{ serviceId: string }> }) {
  const { serviceId } = await params;
  return <ServiceScreen serviceId={serviceId} />;
}
