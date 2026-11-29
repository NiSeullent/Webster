import Link from 'next/link';
import type { HTMLAttributes, ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import s from './ui.module.css';
import { cx } from './cx';

export function Card({ className, padded = true, ...rest }: HTMLAttributes<HTMLDivElement> & { padded?: boolean }) {
  return <div className={cx(s.card, padded && s.cardPadded, className)} {...rest} />;
}

export function Section({ title, action, children, className }: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx(s.section, className)} aria-label={title}>
      {(title || action) && (
        <div className={s.sectionHeader}>
          {title && <h2 className={s.sectionTitle}>{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export interface ListRowProps {
  title: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  icon?: IconName;
  trailing?: ReactNode;
  /** Buttons rendered beside the row's link/button (never nested inside it). */
  actions?: ReactNode;
  href?: string;
  onClick?: () => void;
  /** Show a disclosure chevron (default when `href` is set). */
  chevron?: boolean;
  className?: string;
}

/** One row of a list: leading visual, title/subtitle, trailing content; a link or a button when interactive. */
export function ListRow({ title, subtitle, leading, icon, trailing, actions, href, onClick, chevron, className }: ListRowProps) {
  const content = (
    <>
      {leading ?? (icon ? <span className={s.rowIcon}><Icon name={icon} size={20} /></span> : null)}
      <span className={s.rowText}>
        <span className={s.rowTitle}>{title}</span>
        {subtitle && <span className={s.rowSubtitle}>{subtitle}</span>}
      </span>
      {trailing && <span className={s.rowTrailing}>{trailing}</span>}
      {(chevron ?? Boolean(href)) && <Icon name="forward" size={18} className={s.rowChevron} />}
    </>
  );
  if (href) {
    return (
      <li className={cx(s.row, actions ? s.rowWithActions : undefined, className)}>
        <Link href={href} className={s.rowInteractive}>
          {content}
        </Link>
        {actions && <span className={s.rowActions}>{actions}</span>}
      </li>
    );
  }
  if (onClick) {
    return (
      <li className={cx(s.row, actions ? s.rowWithActions : undefined, className)}>
        <button type="button" onClick={onClick} className={s.rowInteractive}>
          {content}
        </button>
        {actions && <span className={s.rowActions}>{actions}</span>}
      </li>
    );
  }
  return (
    <li className={cx(s.row, actions ? s.rowWithActions : undefined, className)}>
      <div className={s.rowStatic}>{content}</div>
      {actions && <span className={s.rowActions}>{actions}</span>}
    </li>
  );
}

export function List({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <ul className={cx(s.list, className)} aria-label={label}>
      {children}
    </ul>
  );
}
