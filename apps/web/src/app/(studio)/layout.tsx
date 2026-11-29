import type { ReactNode } from 'react';

/** Studio editor routes render full-screen, without the service shell (the root layout provides session, toasts, dialogs). */
export default function StudioLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
