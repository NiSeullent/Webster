import type { Metadata } from 'next';
import { StudioScreen } from '@/features/studio/StudioScreen';

export const metadata: Metadata = { title: 'Studio' };

export default function Page() {
  return <StudioScreen />;
}
