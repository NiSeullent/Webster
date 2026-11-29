import Link from 'next/link';
import type { ReactNode } from 'react';
import s from './public.module.css';

/** Minimal service chrome around share pages (/s, /st, /l): brand, owner attribution, and an app entry point. */
export function PublicChrome({ children, owner }: { children: ReactNode; owner?: { id: string; display_name: string; handle: string } | null }) {
  return (
    <div className={s.page}>
      <header className={s.bar}>
        <Link href="/feed" className={s.brand} aria-label="WEBSTER">
          <span className={s.logo} aria-hidden>
            W
          </span>
          <span>WEBSTER</span>
        </Link>
        {owner && (
          <Link href={`/u/${owner.id}`} className={s.owner}>
            {owner.display_name} <span className={s.handle}>@{owner.handle}</span>
          </Link>
        )}
        <Link href="/feed" className={s.open}>
          Open feed
        </Link>
      </header>
      <main id="main" className={s.main}>
        {children}
      </main>
    </div>
  );
}
