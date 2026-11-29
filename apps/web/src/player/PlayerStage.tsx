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

export function useStage(feedSiteBar: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [geometry, setGeometry] = useState<CanvasGeometry | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setGeometry(computeCanvas({ stageWidth: Math.round(r.width), stageHeight: Math.round(r.height), feedSiteBar }));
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
  return { ref, geometry };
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
}

export function PlayerStage({ stageRef, geometry, surface, children, aside, overlay, className, attrs, label }: PlayerStageProps) {
  const column = geometry?.presentation === 'column';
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
