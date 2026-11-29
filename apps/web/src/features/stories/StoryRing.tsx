'use client';
import Link from 'next/link';
import { Avatar, Icon } from '@/ui';
import { useCursorList } from '@/lib/api/hooks';
import { useSession } from '@/lib/session';
import s from './stories.module.css';

/**
 * Home story ring (getStoryRing): the viewer first, then followed users and friends with unseen stories. Each entry
 * opens the story player route `/st/<storyId>` (the player is Agent 08b's). "Your story" links to story creation.
 */
export function StoryRing() {
  const { viewer } = useSession();
  const ring = useCursorList('getStoryRing', undefined, { limit: 30, enabled: Boolean(viewer) });
  const mine = ring.items.find((e) => e.user.id === viewer?.id);
  const others = ring.items.filter((e) => e.user.id !== viewer?.id);
  if (!viewer || ring.error) return null;
  return (
    <nav aria-label="Stories" className={s.ring}>
      <ul className={s.ringList}>
        <li>
          {mine ? (
            <Link href={`/st/${mine.stories[0]!.id}`} className={s.ringItem} aria-label="Your story">
              <Avatar name={viewer.display_name} src={viewer.avatar?.url} size={64} ring={mine.has_unseen} decorative />
              <span className={s.ringName}>Your story</span>
            </Link>
          ) : (
            <Link href="/stories/new" className={s.ringItem} aria-label="Your story: create a story">
              <span className={s.addBubble}>
                <Avatar name={viewer.display_name} src={viewer.avatar?.url} size={64} decorative />
                <span className={s.plus} aria-hidden>
                  <Icon name="plus" size={14} />
                </span>
              </span>
              <span className={s.ringName}>Your story</span>
            </Link>
          )}
        </li>
        {others.map((e) => {
          const next = e.stories.find((x) => !x.seen) ?? e.stories[0]!;
          return (
            <li key={e.user.id}>
              <Link
                href={`/st/${next.id}`}
                className={s.ringItem}
                aria-label={`${e.user.display_name}: ${e.stories.length} ${e.stories.length === 1 ? 'story' : 'stories'}${e.has_unseen ? ', new' : ''}`}
                data-unseen={e.has_unseen}
              >
                <Avatar name={e.user.display_name} src={e.user.avatar?.url} size={64} ring={e.has_unseen} decorative />
                <span className={s.ringName}>{e.user.display_name}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
