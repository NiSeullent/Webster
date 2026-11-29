import { useLocalSearchParams } from 'expo-router';
import { GuestbookView } from '@/features/guestbook/GuestbookView';

/** `/u/<userId>/guestbook`: the user's guestbook (getUserGuestbook), same screen as `/guestbook/<usr_…>`. */
export default function UserGuestbookRoute() {
  const { userId = '' } = useLocalSearchParams<{ userId: string }>();
  return <GuestbookView id={userId} />;
}
