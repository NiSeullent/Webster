import type { Metadata } from 'next';
import { BusinessPublicScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Shop' };

export default async function Page({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  return <BusinessPublicScreen businessId={businessId} />;
}
