import Link from 'next/link';
import { EmptyState } from '@/ui';

export default function NotFound() {
  return (
    <main id="main" style={{ display: 'grid', placeItems: 'center', minHeight: '100dvh', padding: 16 }}>
      <EmptyState icon="info" title="Not found" description="This page doesn’t exist, or it isn’t visible to you." action={<Link href="/">Back to WEBSTER</Link>} />
    </main>
  );
}
