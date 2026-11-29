import { useLocalSearchParams } from 'expo-router';
import { ShopPage } from '@/features/Commerce';

export default function BusinessPage() {
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  return <ShopPage businessId={businessId} />;
}
