import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from '@/ui';
import s from './page.module.css';

export interface PageHeaderProps {
  title: string;
  subtitle?: ReactNode;
  /** Back link (stack screens such as a conversation or a followers list). */
  backHref?: string;
  actions?: ReactNode;
}

/** The single `<h1>` of a screen. */
export function PageHeader({ title, subtitle, backHref, actions }: PageHeaderProps) {
  return (
    <div className={s.header}>
      {backHref && (
        <Link href={backHref} className={s.back} aria-label="Back">
          <Icon name="back" size={22} />
        </Link>
      )}
      <div className={s.titles}>
        <h1 className={s.title}>{title}</h1>
        {subtitle && <p className={s.subtitle}>{subtitle}</p>}
      </div>
      {actions && <div className={s.actions}>{actions}</div>}
    </div>
  );
}

/** Vertical rhythm for screen content. */
export function Screen({ children }: { children: ReactNode }) {
  return <div className={s.screen}>{children}</div>;
}
