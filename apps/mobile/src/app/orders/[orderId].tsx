import { useLocalSearchParams } from 'expo-router';
import { OrderDetail } from '@/features/Commerce';

export default function OrderScreen() {
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  return <OrderDetail orderId={orderId} />;
}
