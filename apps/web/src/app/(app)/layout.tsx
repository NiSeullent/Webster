import type { ReactNode } from 'react';
import { AppShell } from '@/shell/AppShell';
import { getViewerOrNull } from '@/lib/api/server';
import { SessionProvider } from '@/lib/session';
import { RealtimeProvider } from '@/lib/realtime';

/** Signed-in service area: the viewer is loaded server-side with cookie forwarding (getMe). */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewerOrNull();
  return (
    <SessionProvider initialViewer={viewer}>
      <RealtimeProvider>
        <AppShell>{children}</AppShell>
      </RealtimeProvider>
    </SessionProvider>
  );
}
