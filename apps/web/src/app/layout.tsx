import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { colors, themeStylesheet } from '@webster/ui-tokens';
import { ToastProvider } from '@/ui';
import { THEME_COOKIE, publicOrigin } from '@/lib/config';
import { getViewerOrNull } from '@/lib/api/server';
import { SessionProvider } from '@/lib/session';
import { HostDialogsProvider } from '@/player/HostDialogs';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL(publicOrigin()),
  title: { default: 'WEBSTER', template: '%s · WEBSTER' },
  description: 'Websites as short-form social content.',
  applicationName: 'WEBSTER',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // The on-screen keyboard resizes only the visual viewport (viewport.md V-7.6): the canvas keeps its height and
  // the page does not re-page while typing. Pinch zoom stays allowed (no maximum-scale / user-scalable=no).
  interactiveWidget: 'resizes-visual',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: colors.light.bg },
    { media: '(prefers-color-scheme: dark)', color: colors.dark.bg },
  ],
};

const THEME_CSS = themeStylesheet();

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = (await cookies()).get(THEME_COOKIE)?.value;
  const dataTheme = theme === 'light' || theme === 'dark' ? theme : undefined;
  const viewer = await getViewerOrNull();
  return (
    <html lang="en" data-theme={dataTheme} suppressHydrationWarning>
      <head>
        <style id="wui-theme" dangerouslySetInnerHTML={{ __html: THEME_CSS }} />
      </head>
      <body>
        <ToastProvider>
          <SessionProvider initialViewer={viewer}>
            <HostDialogsProvider>{children}</HostDialogsProvider>
          </SessionProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
