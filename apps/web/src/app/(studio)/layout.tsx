import type { ReactNode } from 'react';
import { RealtimeProvider } from '@/lib/realtime';

/**
 * Studio editor routes render full-screen, without the service shell (the root layout provides session, toasts,
 * dialogs). The realtime connection delivers `build.completed` frames for the Studio's server-check status.
 */
export default function StudioLayout({ children }: { children: ReactNode }) {
  return <RealtimeProvider>{children}</RealtimeProvider>;
}
