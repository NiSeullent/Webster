import type { ReactNode } from 'react';
import { AppShell } from '@/shell/AppShell';
import { RealtimeProvider } from '@/lib/realtime';

/**
 * Service area. The viewer is loaded server-side with cookie forwarding (`getMe`, root layout → SessionProvider);
 * the realtime connection lives for the whole signed-in session.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <RealtimeProvider>
      <AppShell>{children}</AppShell>
    </RealtimeProvider>
  );
}
