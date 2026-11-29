import { useLocalSearchParams } from 'expo-router';
import { FollowList } from '@/features/FollowList';

/** `/u/<userId>/following` (G3 Follow): opened from the profile counts. */
export default function FollowingRoute() {
  const { userId = '' } = useLocalSearchParams<{ userId: string }>();
  return <FollowList userId={userId} kind="following" />;
}
