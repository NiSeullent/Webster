import type { Metadata } from 'next';
import { EditProfileScreen } from '@/features/settings/SettingsScreens';

export const metadata: Metadata = { title: 'Edit profile' };

export default function Page() {
  return <EditProfileScreen />;
}
