/**
 * Single source of the service navigation. Stage-B agents add a secondary entry here when they add a section.
 */
import type { IconName } from '@/ui';

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  /** Path prefixes that mark this item as current (default: href). */
  match?: string[];
}

/** Bottom tab bar (phones) and the first group of the rail / sidebar. */
export const PRIMARY_NAV: readonly NavItem[] = [
  { href: '/', label: 'Home', icon: 'home', match: ['/'] },
  { href: '/feed', label: 'Feed', icon: 'feed' },
  { href: '/explore', label: 'Explore', icon: 'explore' },
  { href: '/studio', label: 'Studio', icon: 'studio' },
  { href: '/profile', label: 'Profile', icon: 'profile', match: ['/profile', '/u/'] },
];

/** Entry points in the header on every size. */
export const HEADER_NAV = {
  notifications: { href: '/notifications', label: 'Notifications', icon: 'bell' },
  messages: { href: '/messages', label: 'Messages', icon: 'message' },
} as const satisfies Record<string, NavItem>;

/** Second group of the desktop sidebar and the "More" list of the profile screen. */
export const SECONDARY_NAV: readonly NavItem[] = [
  { href: '/notifications', label: 'Notifications', icon: 'bell' },
  { href: '/messages', label: 'Messages', icon: 'message' },
  { href: '/friends', label: 'Friends', icon: 'users' },
  { href: '/stories', label: 'Stories', icon: 'story' },
  { href: '/bookmarks', label: 'Bookmarks', icon: 'bookmark' },
  { href: '/collections', label: 'Collections', icon: 'collection' },
  { href: '/guestbook', label: 'Guestbook', icon: 'guestbook' },
  { href: '/activity', label: 'Activity', icon: 'activity' },
  { href: '/share', label: 'Share links', icon: 'link' },
  { href: '/business', label: 'Business', icon: 'business' },
  { href: '/cart', label: 'Cart & orders', icon: 'business', match: ['/cart', '/orders'] },
  { href: '/marketplace', label: 'Marketplace', icon: 'marketplace' },
  { href: '/settings', label: 'Settings', icon: 'settings' },
];

/** Moderation console entry, rendered only for moderators and admins. */
export const ADMIN_NAV: NavItem = { href: '/admin', label: 'Moderation', icon: 'shield' };

export function isActive(item: NavItem, pathname: string): boolean {
  const prefixes = item.match ?? [item.href];
  return prefixes.some((p) => (p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`)));
}
