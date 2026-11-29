import type { Metadata } from 'next';
import { SettingsScreen } from '@/features/settings/SettingsScreens';

export const metadata: Metadata = { title: 'Settings' };

export default function Page() {
  return <SettingsScreen />;
}
