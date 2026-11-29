import { Link } from 'expo-router';
import { EmptyState, Screen } from '@/ui';

export default function NotFound() {
  return (
    <Screen>
      <EmptyState title="Not found" description="This page doesn’t exist, or it isn’t visible to you." action={<Link href="/">Back to WEBSTER</Link>} />
    </Screen>
  );
}
