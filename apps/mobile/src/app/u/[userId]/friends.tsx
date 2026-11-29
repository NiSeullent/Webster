import { useLocalSearchParams } from 'expo-router';
import { FollowList } from '@/features/FollowList';

/** `/u/<userId>/friends`: a user's friends (listFriends), opened from the profile counts. */
export default function UserFriendsRoute() {
  const { userId = '' } = useLocalSearchParams<{ userId: string }>();
  return <FollowList userId={userId} kind="friends" />;
}
