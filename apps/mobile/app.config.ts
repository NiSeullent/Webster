import type { ExpoConfig } from 'expo/config';

/**
 * WEBSTER mobile (Expo, expo-router).
 *
 * Deep links (ADR-0705):
 * - custom scheme `webster://` (e.g. `webster://s/sit_…`)
 * - iOS universal links: `applinks:<host>` (the API serves /.well-known/apple-app-site-association), and
 *   `webcredentials:<host>` (the same AASA lists the app under webcredentials: password autofill / shared credentials)
 * - Android App Links: `autoVerify` intent filters for /s/*, /st/*, /@*, /c/* (the API serves assetlinks.json)
 *
 * Build-time env: WEBSTER_LINK_HOST (default webster.app), WEBSTER_API_ORIGIN (default http://localhost:18000),
 * WEBSTER_PUBLIC_ORIGIN (default https://<link host>).
 */
const LINK_HOST = process.env.WEBSTER_LINK_HOST ?? 'webster.app';
const API_ORIGIN = process.env.WEBSTER_API_ORIGIN ?? 'http://localhost:18000';
const PUBLIC_ORIGIN = process.env.WEBSTER_PUBLIC_ORIGIN ?? `https://${LINK_HOST}`;

// Keep in sync with LINK_PATH_PREFIXES in src/lib/deeplinks.ts (checked by tests/deeplinks.test.mjs).
const LINK_PREFIXES = ['/s/', '/st/', '/@', '/c/'];

const config: ExpoConfig = {
  name: 'WEBSTER',
  slug: 'webster',
  scheme: 'webster',
  version: '0.1.0',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: 'app.webster.mobile',
    supportsTablet: true,
    associatedDomains: [`applinks:${LINK_HOST}`, `webcredentials:${LINK_HOST}`],
  },
  android: {
    package: 'app.webster.mobile',
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        category: ['BROWSABLE', 'DEFAULT'],
        data: LINK_PREFIXES.map((pathPrefix) => ({ scheme: 'https', host: LINK_HOST, pathPrefix })),
      },
    ],
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    'expo-web-browser',
    ['expo-image-picker', { photosPermission: 'WEBSTER uses your photos for your profile picture and to send them in messages.', cameraPermission: false, microphonePermission: false }],
    // Push (lib/push.ts): native APNs / FCM device tokens registered with registerDevice.
    'expo-notifications',
  ],
  experiments: { typedRoutes: false },
  extra: {
    apiOrigin: API_ORIGIN,
    publicOrigin: PUBLIC_ORIGIN,
    linkHost: LINK_HOST,
  },
};

export default config;
