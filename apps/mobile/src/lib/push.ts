/**
 * Push registration (G4.Notifications, mobile). After sign-in the app asks for notification permission through
 * expo-notifications, reads the native device token (APNs on iOS, FCM on Android: the server's push adapters talk to
 * those directly, no third-party push relay — brief §3) and registers it with `registerDevice`; sign-out calls
 * `unregisterDevice` with the stored device id before the session ends.
 *
 * Every dependency is injectable so tests/push.test.mjs runs this module under plain `node --test` with mocked
 * expo-notifications, API and storage; the app uses the defaults (lazy-loaded native modules). No top-level import of
 * a React Native module here.
 */
import type { WebsterClient } from '@webster/sdk';

export type PushPlatform = 'ios' | 'android';

export interface PermissionResult {
  status: string;
  granted?: boolean;
  canAskAgain?: boolean;
}

/** The subset of expo-notifications this module uses. */
export interface NotificationsModule {
  getPermissionsAsync(): Promise<PermissionResult>;
  requestPermissionsAsync(): Promise<PermissionResult>;
  getDevicePushTokenAsync(): Promise<{ type: string; data: unknown }>;
  setNotificationChannelAsync?(id: string, channel: { name: string; importance: number }): Promise<unknown>;
}

export interface KeyValueStore {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
  clear(): Promise<void>;
}

export interface PushDeps {
  api: Pick<WebsterClient, 'call'>;
  platform: string;
  notifications?: NotificationsModule;
  store?: KeyValueStore;
  appVersion?: string;
  /** Ask the OS when permission is undetermined (false: only register when already granted). */
  prompt?: boolean;
}

export type PushResult =
  | { status: 'registered'; deviceId: string }
  | { status: 'denied' }
  | { status: 'unsupported'; reason: string };

const DEVICE_KEY = 'webster.push.device';
/** expo-notifications AndroidImportance.HIGH */
const IMPORTANCE_HIGH = 4;

async function defaultNotifications(): Promise<NotificationsModule> {
  return (await import('expo-notifications')) as unknown as NotificationsModule;
}

async function defaultStore(): Promise<KeyValueStore> {
  const SecureStore = await import('expo-secure-store');
  return {
    get: () => SecureStore.getItemAsync(DEVICE_KEY),
    set: (v) => SecureStore.setItemAsync(DEVICE_KEY, v),
    clear: () => SecureStore.deleteItemAsync(DEVICE_KEY),
  };
}

function isGranted(p: PermissionResult): boolean {
  return p.granted === true || p.status === 'granted';
}

/** Current permission without prompting ('granted' | 'denied' | 'undetermined'). */
export async function pushPermission(deps: Pick<PushDeps, 'notifications'> = {}): Promise<string> {
  const n = deps.notifications ?? (await defaultNotifications());
  const p = await n.getPermissionsAsync();
  return isGranted(p) ? 'granted' : p.status;
}

/**
 * Requests permission (when allowed to prompt), reads the device token and registers it: registerDevice
 * `{ platform, push_provider: apns|fcm, push_token, app_version }`. The returned device id is stored for sign-out.
 */
export async function registerForPush(deps: PushDeps): Promise<PushResult> {
  const platform = deps.platform;
  if (platform !== 'ios' && platform !== 'android') return { status: 'unsupported', reason: `platform ${platform}` };
  const n = deps.notifications ?? (await defaultNotifications());
  const store = deps.store ?? (await defaultStore());
  let perm = await n.getPermissionsAsync();
  if (!isGranted(perm) && (deps.prompt ?? true) && perm.canAskAgain !== false) perm = await n.requestPermissionsAsync();
  if (!isGranted(perm)) return { status: 'denied' };
  if (platform === 'android' && n.setNotificationChannelAsync) {
    await n.setNotificationChannelAsync('default', { name: 'WEBSTER', importance: IMPORTANCE_HIGH });
  }
  let token: string;
  try {
    const t = await n.getDevicePushTokenAsync();
    if (typeof t.data !== 'string' || !t.data) return { status: 'unsupported', reason: 'no device token' };
    token = t.data;
  } catch (e) {
    // Expo Go and simulators without push entitlements cannot mint a device token.
    return { status: 'unsupported', reason: e instanceof Error ? e.message : 'no device token' };
  }
  const device = await deps.api.call('registerDevice', {
    body: { platform, push_provider: platform === 'ios' ? 'apns' : 'fcm', push_token: token, ...(deps.appVersion ? { app_version: deps.appVersion } : {}) },
  });
  await store.set(device.id);
  return { status: 'registered', deviceId: device.id };
}

/** Unregisters the stored device (unregisterDevice) and forgets it; call while the session is still valid. */
export async function unregisterPush(deps: Pick<PushDeps, 'api' | 'store'>): Promise<boolean> {
  const store = deps.store ?? (await defaultStore());
  const id = await store.get().catch(() => null);
  if (!id) return false;
  try {
    await deps.api.call('unregisterDevice', { path: { deviceId: id } });
  } catch {
    /* already gone (404) or offline: the server also drops tokens of revoked sessions' devices on failure */
  }
  await store.clear().catch(() => undefined);
  return true;
}
