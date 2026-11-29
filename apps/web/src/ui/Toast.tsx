'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import s from './ui.module.css';
import { cx } from './cx';

export type ToastTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface ToastInput {
  message: string;
  tone?: ToastTone;
  durationMs?: number;
  /** Attribution line (e.g. the site owner for site toasts, design.md D-14.4). */
  source?: string;
}

interface ToastItem extends Required<Omit<ToastInput, 'source'>> {
  id: number;
  source?: string;
}

const Ctx = createContext<((t: ToastInput) => void) | null>(null);

const ICON: Record<ToastTone, IconName> = { neutral: 'info', info: 'info', success: 'check', warning: 'alert', danger: 'alert' };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const show = useCallback((t: ToastInput) => {
    const item: ToastItem = {
      id: ++seq.current,
      message: t.message.slice(0, 140),
      tone: t.tone ?? 'neutral',
      durationMs: Math.min(8000, Math.max(2000, t.durationMs ?? 3500)),
      ...(t.source ? { source: t.source } : {}),
    };
    setItems((prev) => [...prev.slice(-2), item]);
  }, []);
  const dismiss = useCallback((id: number) => setItems((p) => p.filter((x) => x.id !== id)), []);
  const value = useMemo(() => show, [show]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className={s.toastRegion} aria-live="polite" aria-relevant="additions" role="region" aria-label="Notifications">
        {items.map((t) => (
          <ToastView key={t.id} item={t} onDone={() => dismiss(t.id)} />
        ))}
      </div>
    </Ctx.Provider>
  );
}

function ToastView({ item, onDone }: { item: ToastItem; onDone: () => void }) {
  useEffect(() => {
    const h = setTimeout(onDone, item.durationMs);
    return () => clearTimeout(h);
  }, [item.durationMs, onDone]);
  return (
    <div className={cx(s.toast, s[`toast-${item.tone}`])} role={item.tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={ICON[item.tone]} size={18} />
      <div>
        {item.source && <div className={s.toastSource}>{item.source}</div>}
        <div>{item.message}</div>
      </div>
    </div>
  );
}

/** `const toast = useToast(); toast({ message: 'Saved', tone: 'success' })` */
export function useToast(): (t: ToastInput) => void {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}
