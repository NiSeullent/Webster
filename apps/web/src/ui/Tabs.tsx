'use client';
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import s from './ui.module.css';
import { cx } from './cx';

export interface TabItem<K extends string> {
  key: K;
  label: string;
  badge?: number;
}

export interface TabsProps<K extends string> {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  label: string;
  /** Render the selected panel. */
  children?: ReactNode;
}

/** WAI-ARIA tabs with automatic activation (←/→/Home/End). */
export function Tabs<K extends string>({ items, value, onChange, label, children }: TabsProps<K>) {
  const id = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = items.findIndex((t) => t.key === value);
    let n = i;
    if (e.key === 'ArrowRight') n = (i + 1) % items.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = items.length - 1;
    else return;
    e.preventDefault();
    onChange(items[n]!.key);
    refs.current[n]?.focus();
  };
  return (
    <div>
      <div role="tablist" aria-label={label} className={s.tabs} onKeyDown={onKey}>
        {items.map((t, i) => (
          <button
            key={t.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            type="button"
            id={`${id}-tab-${t.key}`}
            aria-selected={t.key === value}
            aria-controls={`${id}-panel`}
            tabIndex={t.key === value ? 0 : -1}
            className={cx(s.tab, t.key === value && s.tabActive)}
            onClick={() => onChange(t.key)}
          >
            {t.label}
            {t.badge ? <span className={s.tabBadge}>{t.badge}</span> : null}
          </button>
        ))}
      </div>
      {children !== undefined && (
        <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${value}`} className={s.tabPanel} tabIndex={0}>
          {children}
        </div>
      )}
    </div>
  );
}
