import type { Metadata } from 'next';
import { PrivacyScreen } from '@/features/settings/SettingsScreens';

export const metadata: Metadata = { title: 'Privacy' };

export default function Page() {
  return <PrivacyScreen />;
}
