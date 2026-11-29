'use client';
/**
 * The stage around the canvas (design.md §10): the canvas is W = min(Sw, 520) wide (360 ≤ W when Sw ≥ 360) and H =
 * Sh tall, centred — expressible in CSS, so the server render already has the final geometry. After mount the stage
 * is measured to know the presentation (`compact` edge to edge vs `column` on an ambient backdrop, design.md §10.3)
 * and the Feed site-bar inset (V-6.4).
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ambientBackdrop, computeCanvas, type CanvasGeometry } from '@webster/design/site';
import s from './player.module.css';

export interface StageInfo {
  geometry: CanvasGeometry | null;
}

/**
 * Width the Feed action column needs beside the canvas (200 px column + 12 px gap on each side). A column stage
 * narrower than canvas + 2 × this (tablets: 820 − 80 px rail = 740 < 520 + 448) keeps the compact site bar over the
 * canvas bottom instead, with its inset (V-6.4): the side column used to be cut off by the stage edge (A10 Q1).
 */
export const SIDE_COLUMN_SPACE = 224;
const SITE_BAR = 56;

export function useStage(feedSiteBar: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [geometry, setGeometry] = useState<CanvasGeometry | null>(null);
  const [side, setSide] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const stageWidth = Math.round(r.width);
      const stageHeight = Math.round(r.height);
      const g = computeCanvas({ stageWidth, stageHeight, feedSiteBar });
      const fits = g.presentation === 'column' && (stageWidth - g.width) / 2 >= SIDE_COLUMN_SPACE;
      setSide(fits);
      // Column presentation without room for the side column: the site bar overlays the canvas as on phones.
      setGeometry(feedSiteBar && g.presentation === 'column' && !fits ? computeCanvas({ stageWidth, stageHeight, feedSiteBar, overlay: { bottom: SITE_BAR } }) : g);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [feedSiteBar]);
  return { ref, geometry, side };
}

export interface PlayerStageProps {
  stageRef: React.RefObject<HTMLDivElement | null>;
  geometry: CanvasGeometry | null;
  /** Opaque surface colour of the current page (`#RRGGBB[AA]`) for the ambient backdrop. */
  surface: string | null;
  children: ReactNode;
  /** Host chrome next to the column (Feed action column) or over the canvas bottom (compact site bar). */
  aside?: ReactNode;
  overlay?: ReactNode;
  className?: string;
  attrs?: Record<string, string>;
  label: string;
  /** Host chrome beside the canvas (useStage `side`); otherwise the aside overlays the canvas bottom. */
  side?: boolean;
}

export function PlayerStage({ stageRef, geometry, surface, children, aside, overlay, className, attrs, label, side }: PlayerStageProps) {
  const column = side ?? geometry?.presentation === 'column';
  let backdrop: CSSProperties | undefined;
  if (surface) {
    try {
      backdrop = { background: ambientBackdrop(surface).css };
    } catch {
      backdrop = undefined;
    }
  }
  return (
    <section ref={stageRef} className={`${s.stage}${className ? ` ${className}` : ''}`} style={backdrop} data-presentation={geometry?.presentation ?? 'unknown'} aria-label={label} {...attrs}>
      <div className={s.canvasBox}>
        {children}
        {overlay}
      </div>
      {aside && <div className={`${s.aside}${column ? ` ${s.asideColumn}` : ''}`}>{aside}</div>}
    </section>
  );
}
