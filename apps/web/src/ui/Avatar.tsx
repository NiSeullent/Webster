import { avatarColor } from '@webster/ui-tokens';
import s from './ui.module.css';
import { cx } from './cx';

export interface AvatarProps {
  /** Image URL (AssetRef.url). */
  src?: string | null;
  /** Display name: used for alt text and the initials fallback. */
  name: string;
  size?: 24 | 32 | 40 | 48 | 64 | 96;
  /** Story ring (unseen story). */
  ring?: boolean;
  className?: string;
  /**
   * Inside a control that already has a name (a profile link labelled "Your profile", a story ring entry): the avatar is
   * hidden from assistive technology, so its initials never become the control's visible-but-unspoken text
   * (WCAG 2.5.3 label in name, ADR-0838).
   */
  decorative?: boolean;
}

export function Avatar({ src, name, size = 40, ring, className, decorative }: AvatarProps) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => Array.from(p)[0] ?? '')
    .join('')
    .toUpperCase();
  const bg = avatarColor(name);
  return (
    <span className={cx(s.avatar, ring && s.avatarRing, className)} style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- media-origin URLs are already sized by the API
        <img src={src} alt={decorative ? '' : name} width={size} height={size} loading="lazy" decoding="async" />
      ) : (
        <span {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': name })} className={s.avatarFallback} style={{ background: bg }}>
          {initials || '?'}
        </span>
      )}
    </span>
  );
}
