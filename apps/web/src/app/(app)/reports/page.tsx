import type { Metadata } from 'next';
import { ReportsScreen } from '@/features/settings/SettingsScreens';

export const metadata: Metadata = { title: 'Your reports' };

export default function Page() {
  return <ReportsScreen />;
}
