import type { Metadata } from 'next';
import { BlockedScreen } from '@/features/settings/SettingsScreens';

export const metadata: Metadata = { title: 'Blocked accounts' };

export default function Page() {
  return <BlockedScreen />;
}
