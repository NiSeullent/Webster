/**
 * Service UI icon set: 24×24, 1.75px strokes, currentColor. Decorative by default (aria-hidden); pass `label` for a
 * standalone meaningful icon.
 */
import type { SVGProps } from 'react';
import { ICON_PATHS, ICON_STROKE_WIDTH } from '@webster/ui-tokens';

const PATHS = ICON_PATHS;

export type IconName = keyof typeof PATHS;

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
  /** Accessible name; omit for decorative icons. */
  label?: string;
  filled?: boolean;
}

export function Icon({ name, size = 24, label, filled, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={ICON_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
