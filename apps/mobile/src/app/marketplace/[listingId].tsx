import { useLocalSearchParams } from 'expo-router';
import { ListingDetail } from '@/features/Commerce';

export default function ListingScreen() {
  const { listingId } = useLocalSearchParams<{ listingId: string }>();
  return <ListingDetail listingId={listingId} />;
}
