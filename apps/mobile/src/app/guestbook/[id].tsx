import { useLocalSearchParams } from 'expo-router';
import { GuestbookView } from '@/features/guestbook/GuestbookView';

/**
 * `/guestbook/<id>`: a guestbook by id (`gbk_…`, what `webster.guestbook.open` pushes), a user's guestbook (`usr_…`,
 * getUserGuestbook) or a site's guestbook (`sit_…`, getSiteGuestbook). See features/guestbook/GuestbookView.tsx.
 */
export default function GuestbookScreen() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  return <GuestbookView id={id} />;
}
