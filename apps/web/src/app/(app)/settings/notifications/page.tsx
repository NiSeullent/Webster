import type { Metadata } from 'next';
import { NotificationSettingsScreen } from '@/features/settings/SettingsScreens';

export const metadata: Metadata = { title: 'Notification settings' };

export default function Page() {
  return <NotificationSettingsScreen />;
}
