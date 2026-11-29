import type { CSSProperties, ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import s from './ui.module.css';
import { cx } from './cx';

export function Skeleton({ width = '100%', height = 16, radius = 8, className }: { width?: CSSProperties['width']; height?: CSSProperties['height']; radius?: number; className?: string }) {
  return <span className={cx(s.skeleton, className)} style={{ width, height, borderRadius: radius }} aria-hidden />;
}

/** A list-shaped loading placeholder, announced once as "Loading". */
export function SkeletonList({ rows = 5, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className={s.skeletonList}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={s.skeletonRow}>
          <Skeleton width={40} height={40} radius={20} />
          <div style={{ flex: 1, display: 'grid', gap: 6 }}>
            <Skeleton width="60%" height={14} />
            <Skeleton width="35%" height={12} />
          </div>
        </div>
      ))}
    </div>
  );
}

export interface EmptyStateProps {
  icon?: IconName;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  tone?: 'neutral' | 'danger' | 'info';
}

export function EmptyState({ icon = 'info', title, description, action, tone = 'neutral' }: EmptyStateProps) {
  return (
    <div className={cx(s.empty, s[`empty-${tone}`])} role={tone === 'danger' ? 'alert' : undefined}>
      <span className={s.emptyIcon}>
        <Icon name={icon} size={28} />
      </span>
      <h2 className={s.emptyTitle}>{title}</h2>
      {description && <p className={s.emptyDesc}>{description}</p>}
      {action && <div className={s.emptyAction}>{action}</div>}
    </div>
  );
}

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={cx(s.badge, s[`badge-${tone}`])}>{children}</span>;
}
