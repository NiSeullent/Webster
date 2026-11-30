'use client';
/**
 * Responsive service shell:
 * - phones (< 768 px): header (Notifications, Messages) + bottom tab bar (Home, Feed, Explore, Studio, Profile)
 * - tablets (768–1199 px): header + left icon rail
 * - desktop (≥ 1200 px): header + labelled sidebar with the secondary sections
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Avatar, BrandMark, Icon, cx } from '@/ui';
import { useSession } from '@/lib/session';
import { DeletionBanner } from '@/features/settings/AccountSettings';
import { ADMIN_NAV, HEADER_NAV, PRIMARY_NAV, SECONDARY_NAV, isActive, type NavItem } from './nav';
import { useUnreadNotifications } from './useUnread';
import s from './shell.module.css';

/** ←/→ (and ↑/↓ in vertical navs) move focus between links; Home/End jump. Tab still works as usual. */
function useArrowNav(orientation: 'horizontal' | 'vertical') {
  return (e: KeyboardEvent<HTMLElement>) => {
    const keys = orientation === 'horizontal' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (![...keys, 'Home', 'End'].includes(e.key)) return;
    const links = Array.from(e.currentTarget.querySelectorAll<HTMLAnchorElement>('a[data-nav]'));
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (i < 0) return;
    e.preventDefault();
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? links.length - 1 : e.key === keys[1] ? (i + 1) % links.length : (i - 1 + links.length) % links.length;
    links[n]?.focus();
  };
}

function NavLink({ item, pathname, variant, badge }: { item: NavItem; pathname: string; variant: 'tab' | 'rail' | 'side'; badge?: number }) {
  const active = isActive(item, pathname);
  return (
    <Link
      href={item.href}
      data-nav
      aria-current={active ? 'page' : undefined}
      className={cx(variant === 'tab' ? s.tab : variant === 'rail' ? s.railLink : s.sideLink, active && s.active)}
    >
      <span className={s.navIcon}>
        <Icon name={item.icon} size={24} filled={active && (item.icon === 'home' || item.icon === 'bookmark' || item.icon === 'heart')} />
        {badge ? <span className={s.dot} aria-hidden>{badge > 99 ? '99+' : badge}</span> : null}
      </span>
      <span className={s.navLabel}>{item.label}</span>
      {badge ? <span className="sr-only">, {badge} unread</span> : null}
    </Link>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  const { viewer } = useSession();
  const unread = useUnreadNotifications(Boolean(viewer));
  const tabKeys = useArrowNav('horizontal');
  const railKeys = useArrowNav('vertical');
  const mainRef = useRef<HTMLElement>(null);

  // Move focus to the main landmark after client navigations so keyboard / screen-reader users land on the content.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div className={s.shell}>
      <a href="#main" className={s.skip}>
        Skip to content
      </a>

      <aside className={s.rail} aria-label="Sidebar">
        <Link href="/" className={s.brand} aria-label="WEBSTER home">
          <BrandMark className={s.logo} />
          <span className={s.brandText}>WEBSTER</span>
        </Link>
        <nav aria-label="Primary" className={s.railNav} onKeyDown={railKeys}>
          {PRIMARY_NAV.map((item) => (
            <NavLink key={item.href} item={item} pathname={pathname} variant="rail" />
          ))}
        </nav>
        <nav aria-label="More" className={s.sideNav} onKeyDown={railKeys}>
          <div className={s.sideHeading}>Library</div>
          {SECONDARY_NAV.map((item) => (
            <NavLink key={item.href} item={item} pathname={pathname} variant="side" badge={item.href === '/notifications' ? unread : undefined} />
          ))}
          {/* Staff only (Me.roles); the console's API calls are re-checked server-side (403 for everyone else). */}
          {viewer?.roles?.some((r) => r === 'admin' || r === 'moderator') && <NavLink item={ADMIN_NAV} pathname={pathname} variant="side" />}
        </nav>
      </aside>

      <div className={s.column}>
        <header className={s.header}>
          <Link href="/" className={s.headerBrand} aria-label="WEBSTER home">
            <BrandMark className={s.logo} />
            <span className={s.brandText}>WEBSTER</span>
          </Link>
          <div className={s.headerActions}>
            <Link
              href={HEADER_NAV.notifications.href}
              className={cx(s.headerButton, isActive(HEADER_NAV.notifications, pathname) && s.active)}
              aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
              aria-current={isActive(HEADER_NAV.notifications, pathname) ? 'page' : undefined}
            >
              <Icon name="bell" size={24} />
              {unread ? (
                <span className={s.dot} aria-hidden>
                  {unread > 99 ? '99+' : unread}
                </span>
              ) : null}
            </Link>
            <Link
              href={HEADER_NAV.messages.href}
              className={cx(s.headerButton, isActive(HEADER_NAV.messages, pathname) && s.active)}
              aria-label="Messages"
              aria-current={isActive(HEADER_NAV.messages, pathname) ? 'page' : undefined}
            >
              <Icon name="message" size={24} />
            </Link>
            {viewer ? (
              <Link href="/profile" className={s.headerAvatar} aria-label={`Your profile (${viewer.display_name})`}>
                <Avatar name={viewer.display_name} src={viewer.avatar?.url} size={32} decorative />
              </Link>
            ) : (
              <Link href="/login" className={s.signIn}>
                Sign in
              </Link>
            )}
          </div>
        </header>

        <main id="main" ref={mainRef} tabIndex={-1} className={s.main}>
          <DeletionBanner />
          {children}
        </main>
      </div>

      <nav aria-label="Primary" className={s.tabBar} onKeyDown={tabKeys}>
        {PRIMARY_NAV.map((item) => (
          <NavLink key={item.href} item={item} pathname={pathname} variant="tab" />
        ))}
      </nav>
    </div>
  );
}
