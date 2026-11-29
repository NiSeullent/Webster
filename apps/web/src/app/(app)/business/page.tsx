import type { Metadata } from 'next';
import { BusinessScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'Business' };

export default function Page() {
  return <BusinessScreen />;
}
