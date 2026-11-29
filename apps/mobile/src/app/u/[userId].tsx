import { useLocalSearchParams } from 'expo-router';
import { Screen } from '@/ui';
import { ProfileView } from '@/features/ProfileView';

export default function UserRoute() {
  const { userId } = useLocalSearchParams<{ userId: string }>();
  return <Screen>{userId ? <ProfileView userId={userId} /> : null}</Screen>;
}
