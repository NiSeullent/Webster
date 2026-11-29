import { useLocalSearchParams } from 'expo-router';
import { FollowList } from '@/features/FollowList';

/** `/u/<userId>/followers` (G3 Follow): opened from the profile counts. */
export default function FollowersRoute() {
  const { userId = '' } = useLocalSearchParams<{ userId: string }>();
  return <FollowList userId={userId} kind="followers" />;
}
