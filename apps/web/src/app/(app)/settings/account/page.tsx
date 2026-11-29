import type { Metadata } from 'next';
import { AccountScreen } from '@/features/settings/SettingsScreens';

export const metadata: Metadata = { title: 'Account' };

export default function Page() {
  return <AccountScreen />;
}
