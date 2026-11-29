import Constants from 'expo-constants';

interface Extra {
  apiOrigin?: string;
  publicOrigin?: string;
  linkHost?: string;
}

const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

/** Go API origin (bearer auth, no cookies). */
export const API_ORIGIN = (extra.apiOrigin ?? 'http://localhost:18000').replace(/\/+$/, '');
/** Public web origin: share URLs and universal links. */
export const PUBLIC_ORIGIN = (extra.publicOrigin ?? 'https://webster.app').replace(/\/+$/, '');
export const LINK_HOST = extra.linkHost ?? 'webster.app';
