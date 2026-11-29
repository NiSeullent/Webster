import Link from 'next/link';
import { BrandMark } from '@/ui/BrandMark';
import type { ReactNode } from 'react';
import s from './public.module.css';

/** Minimal service chrome around share pages (/s, /st, /l): brand, owner attribution, and an app entry point. */
export function PublicChrome({ children, owner, fill }: { children: ReactNode; owner?: { id: string; display_name: string; handle: string } | null; fill?: boolean }) {
  return (
    <div className={fill ? `${s.page} ${s.pageFill}` : s.page}>
      <header className={s.bar}>
        <Link href="/feed" className={s.brand} aria-label="WEBSTER">
          <BrandMark className={s.logo} />
          <span>WEBSTER</span>
        </Link>
        {owner && (
          <Link href={`/u/${owner.id}`} className={s.owner}>
            {owner.display_name} <span className={s.handle}>@{owner.handle}</span>
          </Link>
        )}
        {/* The site player's More menu (Share, Report) is portalled here (src/player/SitePlayer.tsx). */}
        {fill && <div id="wv-player-actions" style={{ display: 'flex', alignItems: 'center', flex: 'none' }} />}
        <Link href="/feed" className={s.open}>
          Open feed
        </Link>
      </header>
      <main id="main" className={fill ? `${s.main} ${s.mainFill}` : s.main}>
        {children}
      </main>
    </div>
  );
}
