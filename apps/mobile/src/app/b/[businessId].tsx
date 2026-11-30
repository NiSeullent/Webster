import { useLocalSearchParams } from 'expo-router';
import { ShopPage } from '@/features/Commerce';
import { parseShopFocus } from '@/features/shop-focus';

/** `/b/<businessId>[?focus=product:<id>|service:<id>]` (Explore product / service hits). */
export default function BusinessPage() {
  const { businessId, focus } = useLocalSearchParams<{ businessId: string; focus?: string }>();
  return <ShopPage businessId={businessId} focus={parseShopFocus(focus)} />;
}
