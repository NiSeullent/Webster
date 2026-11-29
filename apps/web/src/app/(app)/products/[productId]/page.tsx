import type { Metadata } from 'next';
import { ProductScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Product' };

export default async function Page({ params }: { params: Promise<{ productId: string }> }) {
  const { productId } = await params;
  return <ProductScreen productId={productId} />;
}
