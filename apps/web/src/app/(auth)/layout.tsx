import Link from 'next/link';
import { BrandMark } from '@/ui/BrandMark';
import type { ReactNode } from 'react';
import s from '@/features/auth/auth.module.css';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className={s.page}>
      <main className={s.card} id="main">
        <Link href="/feed" className={s.brand} aria-label="WEBSTER">
          <BrandMark className={s.logo} />
          WEBSTER
        </Link>
        {children}
      </main>
    </div>
  );
}
