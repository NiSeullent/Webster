import type { Metadata } from 'next';
import { AcquisitionsScreen } from '@/features/commerce/CommerceScreens';

export const metadata: Metadata = { title: 'My library' };

export default function Page() {
  return <AcquisitionsScreen />;
}
