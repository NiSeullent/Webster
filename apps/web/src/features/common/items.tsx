'use client';
/** Shared item renderers for API objects (UserSummary, SiteCard). */
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Schema } from '@webster/sdk';
import { Avatar, Badge, Icon, ListRow } from '@/ui';
import { compact, timeAgo } from './format';
import s from './items.module.css';

export function UserRow({ user, subtitle, trailing, actions }: { user: Schema<'UserSummary'>; subtitle?: ReactNode; trailing?: ReactNode; actions?: ReactNode }) {
  return (
    <ListRow
      href={`/u/${user.id}`}
      leading={<Avatar name={user.display_name} src={user.avatar?.url} size={40} />}
      title={
        <>
          {user.display_name}
          {user.verified && <Icon name="check" size={14} label="Verified" className={s.verified} />}
        </>
      }
      subtitle={subtitle ?? `@${user.handle}`}
      trailing={trailing}
      actions={actions}
      chevron={false}
    />
  );
}

/** Tappable card of a published site (opens the share URL `/s/<siteId>`, where the player lives). */
export function SiteCardItem({ site, reason, children }: { site: Schema<'SiteCard'>; reason?: string; children?: ReactNode }) {
  return (
    <article className={s.siteCard} data-site-id={site.id}>
      <Link href={`/s/${site.id}`} className={s.siteLink}>
        <div className={s.cover} aria-hidden>
          {site.cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={site.cover.url} alt="" loading="lazy" />
          ) : (
            <span className={s.coverFallback}>{Array.from(site.title)[0] ?? 'W'}</span>
          )}
          <span className={s.kind}>{site.kind}</span>
        </div>
        <div className={s.meta}>
          <h3 className={s.siteTitle}>{site.title}</h3>
          {site.description && <p className={s.siteDesc}>{site.description}</p>}
        </div>
      </Link>
      <div className={s.footer}>
        <Link href={`/u/${site.owner.id}`} className={s.owner}>
          <Avatar name={site.owner.display_name} src={site.owner.avatar?.url} size={24} />
          <span>{site.owner.display_name}</span>
        </Link>
        <span className={s.stats}>
          {reason && <Badge tone="accent">{reason}</Badge>}
          <span aria-label={`${site.counts.reactions} reactions`}>
            <Icon name="heart" size={14} /> {compact(site.counts.reactions)}
          </span>
          <span aria-label={`${site.counts.comments} comments`}>
            <Icon name="comment" size={14} /> {compact(site.counts.comments)}
          </span>
          {site.published_at && <time dateTime={site.published_at}>{timeAgo(site.published_at)}</time>}
        </span>
      </div>
      {children}
    </article>
  );
}

export function SiteGrid({ children }: { children: ReactNode }) {
  return <div className={s.grid}>{children}</div>;
}
