import type { Metadata } from 'next';
import { MutedScreen } from '@/features/settings/SettingsScreens';

export const metadata: Metadata = { title: 'Muted accounts' };

export default function Page() {
  return <MutedScreen />;
}
