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
}

const HUES = [250, 200, 160, 30, 330, 280, 10, 120];

export function Avatar({ src, name, size = 40, ring, className }: AvatarProps) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => Array.from(p)[0] ?? '')
    .join('')
    .toUpperCase();
  const hue = HUES[Array.from(name).reduce((a, c) => a + c.codePointAt(0)!, 0) % HUES.length];
  return (
    <span className={cx(s.avatar, ring && s.avatarRing, className)} style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- media-origin URLs are already sized by the API
        <img src={src} alt={name} width={size} height={size} loading="lazy" decoding="async" />
      ) : (
        <span role="img" aria-label={name} className={s.avatarFallback} style={{ background: `hsl(${hue} 55% 45%)` }}>
          {initials || '?'}
        </span>
      )}
    </span>
  );
}
